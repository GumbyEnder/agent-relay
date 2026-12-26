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
  CREATE TABLE buzzy_board_companies (user_id text, session_id text, company_id text);
  CREATE TABLE buzzy_company_people (company_id text, owner_user_id text, member_user_id text);
  CREATE TABLE buzzy_companies (id text, user_id text, name text);
  CREATE TABLE buzzy_whiteboards (user_id text, session_id text, state jsonb, updated_at timestamptz);
  INSERT INTO "user" VALUES ('owner', 'Owner Name');
  INSERT INTO buzzy_privacy_mode VALUES ('owner', 'open', '2020-01-01', 'oh_0');
  INSERT INTO buzzy_sessions SELECT 'board' || n, 'builder', CASE WHEN n = 1 THEN '' ELSE 'Title ' || n END FROM generate_series(1,100) n;
  INSERT INTO buzzy_board_builds SELECT 'build' || n, 'builder', 'board' || n, CASE WHEN n = 2 THEN 'missing' ELSE 'owner' END, 'src' || n, 'Source ' || n, '{"large":"state"}', '2020-01-01'::timestamptz + n * interval '1 day' FROM generate_series(1,100) n;
  INSERT INTO buzzy_board_changes VALUES
    ('old', 'build1', 'accepted', 'old summary', '2020-01-01'),
    ('new', 'build1', 'declined', 'new summary', '2020-01-02'),
    ('replaced', 'build1', 'replaced', 'ignored', '2020-01-03');
  INSERT INTO buzzy_whiteboards VALUES
    ('builder', 'board1', '{"cards":[{"id":"a","kind":"chat","title":"Chat"},{"id":"b","kind":"photo","title":"The bakery","url":"/api/buzzy/assets/7","contentType":"image/png","body":"LONG WORDS"},{"id":"c","kind":"audio","title":"Folk / banjo / vocals","url":"/api/buzzy/assets/8","contentType":"audio/mpeg"}],"links":[],"ink":"LONG INK"}', '2020-02-01'),
    ('builder', 'board3', '{"links":[]}', '2020-02-02'),
    ('someone else', 'board4', '{"cards":[{"id":"x","kind":"note","title":"Not mine"}]}', '2020-02-03');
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
  // What its card shows: the names and the kinds of what is on my copy, a picture on it, when it last changed.
  titles: ["The bakery", "Folk / banjo / vocals"], kinds: ["photo", "audio"], picture: "/api/buzzy/assets/7", updatedAt: "2020-02-01T00:00:00.000Z",
  owner: "Owner", createdAt: "2020-01-02T00:00:00.000Z", canSend: true, why: "",
  lastSent: { id: "new", status: "declined", summary: "new summary", at: "2020-01-02T00:00:00.000Z" },
});
assert.equal(builds[98]!.canSend, false);
assert.equal(builds[98]!.lastSent, null);
assert.ok(queries.length <= 2, `expected at most 2 queries, got ${queries.length}`);
assert.ok(!queries.some((q) => /\bb\.\*|\bsource_state\b/i.test(q)), "list must not fetch source state");
assert.deepEqual([builds[97]!.kinds, builds[96]!.titles, builds[96]!.updatedAt], [[], [], "2020-01-05T00:00:00.000Z"], "a board with no cards, and one that isn't mine, show nothing");
assert.ok(!queries.some((q) => /\bw\.state\b(?!\s*->)/.test(q)), "a board can be a megabyte: the list takes only what its card shows");
await db.close();
console.log("shared builds: constant query count and unchanged results");
