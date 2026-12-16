import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const s = readFileSync('src/lib/buzzy/chat.nitro.ts', 'utf8');
const section = s.slice(s.indexOf('if (method === "POST" && path === "/api/buzzy/team/accept")'), s.indexOf('const teamMember = path.match'));
const statement = section.match(/const activated = await sql`([\s\S]*?)`/)[1]
  .replace('${user.id}', "'user'").replace('${inv.member_id}', "'member'").replace('${token}', "'token'");
assert.match(section, /if \(!activated\.length\)/);
const db = new PGlite();
await db.exec(`CREATE TABLE buzzy_team_members (id text, status text, member_user_id text, accepted_at timestamptz);
CREATE TABLE buzzy_team_invites (token text, member_id text, used_at timestamptz, expires_at timestamptz);
INSERT INTO buzzy_team_members VALUES ('member', 'invited', NULL, NULL);
INSERT INTO buzzy_team_invites VALUES ('token', 'member', NULL, 'infinity');`);
// Acceptance reads the invite; revocation then wins before its conditional update.
assert.equal((await db.query("SELECT * FROM buzzy_team_invites WHERE token = 'token'")).rows.length, 1);
await db.exec("UPDATE buzzy_team_members SET status = 'revoked', member_user_id = NULL; DELETE FROM buzzy_team_invites");
assert.equal((await db.query(statement)).rows.length, 0);
assert.equal((await db.query('SELECT status FROM buzzy_team_members')).rows[0].status, 'revoked');
await db.exec("UPDATE buzzy_team_members SET status = 'invited'; INSERT INTO buzzy_team_invites VALUES ('token', 'member', NULL, 'infinity')");
assert.equal((await db.query(statement)).rows.length, 1);
assert.equal((await db.query(statement)).rows.length, 0);
await db.close();
