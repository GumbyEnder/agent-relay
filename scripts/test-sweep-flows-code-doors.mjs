import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import { spawnSync } from 'node:child_process';
if (!process.env.FLOWS_CASE) {
 for (const mode of ['negation','mixed','unavailable','failed-review']) {
  const run = spawnSync(process.execPath,[new URL(import.meta.url).pathname],{stdio:'inherit',env:{...process.env,FLOWS_CASE:mode}});
  assert.equal(run.status,0,mode);
 }
 process.exit(0);
}
const jiti = createJiti(import.meta.url,{alias:{'@':process.cwd()+'/src'}});
const {durableBoard:board,ensureBoardReady} = await jiti.import('../src/lib/board-store.server.ts');
const {getSql} = await jiti.import('../src/lib/db.ts');
const {startCodeProject,advanceCodeProject,ownerActs} = await jiti.import('../src/lib/buzzy/codeMonkey.server.ts');
await ensureBoardReady(); const sql = await getSql();
const mode = process.env.FLOWS_CASE || 'negation';
process.env.BZ_CODE_HARNESS = 'claude_code'; process.env.BZ_CODE_REVIEW_HARNESS = mode === 'unavailable' ? 'claude_code' : 'codex';
const user='doors-'+mode;
const mixed=mode==='mixed';
const title=mixed?'Send customers their receipts and charge their cards':'Publish the game on itch.io';
const words=mixed?'Send customers their receipts. Budget $30.':mode==='negation'?'Do not publish it until I approve it. Budget $30.':'Publish the game on itch.io. Budget $30.';
const p=await startCodeProject(sql,user,{words,card:{making:'a customer game',why:'people can play together',forWhom:'our customers',outcome:'people can play',doneWhen:['Customers can open the game'],stakes:'product'},slices:[{key:'s1',title,shows:'check the prepared result',doneWhen:['The result can be checked']}]});
assert.ok(p.ok,JSON.stringify(p));
const link = (await sql`SELECT data FROM buzzy_jobs WHERE id = ${p.jobId}`)[0].data.codeMonkey;
const slice = link.slices[0];
await board.claim(slice.missionId,link.agentName);
await board.deliver(slice.missionId,link.agentName,'Prepared', ['https://example.test/proof']);
let view=await advanceCodeProject(sql,user,p.jobId);
if (mode !== 'unavailable') {
 const current = (await sql`SELECT data FROM buzzy_jobs WHERE id = ${p.jobId}`)[0].data.codeMonkey;
 const review=current.slices[0].reviewMissionId; assert.ok(review);
 if(mode==='failed-review') {
  await board.claim(review,link.reviewerName); await board.deliver(review,link.reviewerName,'VERDICT FAIL');
  assert.equal((await ownerActs(sql,user,p.jobId,{kind:'looks-right',sliceKey:'s1'})).ok,false);
 } else {
  await board.claim(review,link.reviewerName); await board.deliver(review,link.reviewerName,'VERDICT PASS');
  view=await advanceCodeProject(sql,user,p.jobId);
 }
}
assert.equal((await board.getMission(slice.missionId)).column,'review',mode+' must wait for owner');
if(mode==='unavailable') {assert.equal(view.slices[0].reviewed,'not-available'); assert.equal(view.slices[0].ownerLooks,true); assert.equal((await ownerActs(sql,user,p.jobId,{kind:'looks-right',sliceKey:'s1'})).ok,true);}
