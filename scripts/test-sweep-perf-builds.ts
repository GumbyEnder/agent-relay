import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { openBoardsRoute } from "../src/lib/buzzy/openBoards";
import type { Sql } from "../src/lib/db";

const db = new PGlite();
await db.exec(`
  CREATE TABLE buzzy_privacy_mode (user_id text PRIMARY KEY, mode text, open_since timestamptz, open_handle text);
  CREATE TABLE "user" (id text PRIMARY KEY, name text);
  CREATE TABLE buzzy_sessions (id text, user_id text, title text);
  CREATE TABLE buzzy_board_builds (id text, user_id text, board_id text, source_user_id text, source_board_id text, source_title text, source_state jsonb, created_at timestamptz);
  CREATE TABLE buzzy_board_changes (id text, build_id text, status text, summary text, updated_at timestamptz);
  CREATE TABLE buzzy_board_sharing (user_id text, session_id text, world_at timestamptz, business_at timestamptz, handle text);
  CREATE TABLE buzzy_team_members (owner_user_id text, member_user_id text, status text);
  INSERT INTO "user" VALUES ('owner', 'Owner Name');
  INSERT INTO buzzy_privacy_mode VALUES ('owner', 'open', '2020-01-01', 'oh_0');
  INSERT INTO buzzy_sessions SELECT 'board' || n, 'builder', CASE WHEN n = 1 THEN '' ELSE 'Title ' || n END FROM generate_series(1,100) n;
  INSERT INTO buzzy_board_builds SELECT 'build' || n, 'builder', 'board' || n, CASE WHEN n = 2 THEN 'missing' ELSE 'owner' END, 'src' || n, 'Source ' || n, '{"large":"state"}', '2020-01-01'::timestamptz + n * interval '1 day' FROM generate_series(1,100) n;
  INSERT INTO buzzy_board_changes VALUES
    ('old', 'build1', 'accepted', 'old summary', '2020-01-01'),
    ('new', 'build1', 'declined', 'new summary', '2020-01-02'),
    ('replaced', 'build1', 'replaced', 'ignored', '2020-01-03');
`);
const queries: string[] = [];
const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
  let text = "";
  strings.forEach((s, i) => { text += s + (i < values.length ? `$${i + 1}` : ""); });
  queries.push(text);
  return db.query(text, values).then((r) => r.rows);
}) as unknown as Sql;
sql.query = (async (text: string, values: unknown[] = []) => { queries.push(text); return (await db.query(text, values)).rows; }) as unknown as Sql["query"];
const result = await openBoardsRoute(sql, "builder", "GET", "builds", null, {});
assert.equal(result.status, 200);
const builds = result.body.builds as Record<string, unknown>[];
assert.equal(builds.length, 100);
assert.deepEqual(builds.map((b) => b.id), Array.from({ length: 100 }, (_, i) => `build${100 - i}`));
assert.deepEqual(builds[99], {
  id: "build1", board: "board1", title: "Built on: Source 1", sourceTitle: "Source 1",
  owner: "Owner", createdAt: "2020-01-02T00:00:00.000Z", canSend: true, why: "",
  lastSent: { id: "new", status: "declined", summary: "new summary", at: "2020-01-02T00:00:00.000Z" },
});
assert.equal(builds[98]!.canSend, false);
assert.equal(builds[98]!.lastSent, null);
assert.ok(queries.length <= 2, `expected at most 2 queries, got ${queries.length}`);
assert.ok(!queries.some((q) => /\bb\.\*|\bsource_state\b/i.test(q)), "list must not fetch source state");
await db.close();
console.log("shared builds: constant query count and unchanged results");
