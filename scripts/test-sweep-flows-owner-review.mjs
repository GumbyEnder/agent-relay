import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const jiti = createJiti(import.meta.url,{alias:{'@':process.cwd()+'/src'}});
const { durableBoard: board, ensureBoardReady } = await jiti.import('../src/lib/board-store.server.ts');
const { getSql } = await jiti.import('../src/lib/db.ts');
const { startCodeProject, advanceCodeProject, ownerActs } = await jiti.import(process.env.FLOWS_CODE_MONKEY_MODULE || '../src/lib/buzzy/codeMonkey.server.ts');
process.env.BZ_CODE_HARNESS = 'claude_code';
process.env.BZ_CODE_REVIEW_HARNESS = 'codex';
await ensureBoardReady();
const sql = await getSql();
const user = 'sweep-owner';
const p = await startCodeProject(sql,user,{
 words:'write a launch announcement for the game, budget $30',
 card:{making:'a launch announcement',why:'people who follow us hear the game is out',forWhom:'my newsletter subscribers',outcome:'they hear about the game',doneWhen:['Each subscriber gets one email with the link'],stakes:'product'},
 slices:[{key:'s1',title:'Email every subscriber the launch news',shows:'check your own inbox first',doneWhen:['The email arrives with a working link']}]
});
assert.ok(p.ok);
assert.equal(p.project.slices[0].door,'one-way');
const rows = await sql`SELECT data FROM buzzy_jobs WHERE id = ${p.jobId}`;
const link = rows[0].data.codeMonkey;
const slice = link.slices[0];
await board.claim(slice.missionId,link.agentName);
await board.deliver(slice.missionId,link.agentName,'Built the draft',['https://example.test/proof']);
await advanceCodeProject(sql,user,p.jobId);
assert.equal((await board.getMission(slice.missionId)).column,'review');
const result = await ownerActs(sql,user,p.jobId,{kind:'looks-right',sliceKey:'s1'});
assert.equal(result.ok,false);
assert.equal((await board.getMission(slice.missionId)).column,'review');
