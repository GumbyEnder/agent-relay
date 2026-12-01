import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const source = readFileSync('src/lib/buzzy/chat.nitro.ts', 'utf8');
const section = source.slice(source.indexOf('const teamMember = path.match'), source.indexOf('// Proof that scoping works'));
const statement = section.match(/const rows = await sql`([\s\S]*?)`/)[1]
  .replace('${teamMember[1]}', "'member'").replace('${acting.accountId}', "'owner'");
const db = new PGlite();
await db.exec(`CREATE TABLE buzzy_team_members (id text, owner_user_id text, email text, role text, status text, member_user_id text);
CREATE TABLE buzzy_delegations (member_id text, revoked_at timestamptz);
INSERT INTO buzzy_team_members VALUES ('member', 'owner', 'x', 'member', 'active', 'user');
INSERT INTO buzzy_delegations VALUES ('member', NULL);`);
assert.equal((await db.query(statement)).rows.length, 1);
await db.exec("UPDATE buzzy_team_members SET status = 'invited' WHERE id = 'member'; UPDATE buzzy_team_members SET status = 'active' WHERE id = 'member'");
assert.equal((await db.query('SELECT * FROM buzzy_delegations WHERE revoked_at IS NULL')).rows.length, 0);
await db.close();
