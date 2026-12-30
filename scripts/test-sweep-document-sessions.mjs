#!/usr/bin/env node
// Each document in the person's own list says which conversation it was written in, so Inspiration
// can show a picture made there (owner, 2026-12-23: "the inspiration page should try to find an image
// wherever possible"), and which agent that conversation is with, so the Library shows its face (owner, the
// same day). Someone on a team who opens the account owner's documents is not told that.
//
// Runs the real query from chat.nitro.ts on an in-memory database. Run: node scripts/test-sweep-document-sessions.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const src = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
const section = src.slice(src.indexOf("// ── GET /api/buzzy/documents —"), src.indexOf("// ── GET /api/buzzy/documents/:id?"));
assert.match(section, /const jobIds = acting\.accountId === user\.id \? /, "only the person's own list asks for conversations");
assert.match(section, /session_id: sessionOf\.get\(/);
const query = section.match(/const writtenIn = jobIds\.length \? await sql(?:<[^`]*>)?`([\s\S]*?)`/);
assert.ok(query, "the query is there");

const db = new PGlite();
await db.exec(`CREATE TABLE buzzy_chat_messages(user_id text, job_id text, session_id text, created_at timestamptz);
INSERT INTO buzzy_chat_messages VALUES
  ('me', 'job_1', 's_old', '2026-12-01'), ('me', 'job_1', 's_new', '2026-12-20'), ('me', 'job_2', '', '2026-12-20'),
  ('me', 'job_3', 's_3', '2026-12-02'), ('someone', 'job_1', 's_theirs', '2026-12-22'), ('me', 'job_9', 's_9', '2026-12-22');
CREATE TABLE buzzy_sessions(id text, user_id text, agent_id text);
INSERT INTO buzzy_sessions VALUES ('s_new', 'me', 'ag_monkey'), ('s_3', 'me', NULL), ('s_new', 'someone', 'ag_theirs');`);
const sql = async (parts, ...values) => (await db.query(parts.reduce((a, p, i) => a + p + (i < values.length ? "$" + (i + 1) : ""), ""), values)).rows;
const run = new (Object.getPrototypeOf(async function () {}).constructor)("sql", "user", "jobIds", "return sql`" + query[1] + "`");
const rows = await run(sql, { id: "me" }, ["job_1", "job_2", "job_3"]);
assert.deepEqual(rows, [
  { job_id: "job_1", session_id: "s_new", agent_id: "ag_monkey" },
  { job_id: "job_3", session_id: "s_3", agent_id: null },
]);
await db.close();
console.log("document sessions: each document knows its newest conversation and its agent, in the person's own list only");
