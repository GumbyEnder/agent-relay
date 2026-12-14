// Local Planner route, page and state transitions without production data.
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {setLocalScheduledEnabled} from '../src/lib/buzzy/scheduled.ts';

const read=(p)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const html=read('public/buzzy/planner.html'), nav=read('public/buzzy/nav.js'), pages=read('src/lib/buzzy/pages.nitro.ts');
test('desktop shows Planner under More and in accessible settings',()=>{
 assert.match(pages,/const PAGES = new Set\([^\n]*"planner"/);
 assert.match(pages,/href="\/buzzy\/planner" data-nav="planner"/);
 assert.match(nav,/id: "planner", href: "\/buzzy\/planner", label: "Planner", more: true/);
 assert.match(nav,/href="\/buzzy\/planner">Open Planner/);
 assert.match(html,/data-bz-active="planner"/);
 assert.match(html,/needs a running local scheduler/);
 assert.match(html,/call\("PATCH"/);
 assert.match(html,/call\("DELETE"/);
 for(const [,body] of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) new vm.Script(body);
});

test('owner-scoped update holds future runs and skips missed runs when resumed',async()=>{
 const states=[
   {id:'sch_123',user_id:'owner',name:'Morning',enabled:true,next_run_at:180,cadence:'daily'},
   {id:'sch_other',user_id:'somebody',name:'Private',enabled:true,next_run_at:10,cadence:'weekly'}
 ];
 const now=100;
 const sql=async(strings,on,en,id,owner)=>{
   const query=strings.join('?');
   assert.match(query,/WHEN \? AND NOT enabled AND next_run_at <= now\(\)/);
   assert.match(query,/WHERE id = \? AND user_id = \?/);
   assert.equal(on,en);
   const rec=states.find(row=>row.id===id&&row.user_id===owner);
   if(!rec)return [];
   if(on&&!rec.enabled&&rec.next_run_at<=now)rec.next_run_at=now+24;
   rec.enabled=en;
   return [rec];
 };
 assert.equal(await setLocalScheduledEnabled(sql,'owner','sch_other',false),null);
 const pause=await setLocalScheduledEnabled(sql,'owner','sch_123',false);
 assert.equal(pause.enabled,false);
 assert.equal(pause.next_run_at,180);
 const resume=await setLocalScheduledEnabled(sql,'owner','sch_123',true);
 assert.equal(resume.enabled,true);
 assert.equal(resume.next_run_at,180);
 pause.enabled=false; pause.next_run_at=10;
 assert.equal((await setLocalScheduledEnabled(sql,'owner','sch_123',true)).next_run_at,124);
 assert.equal(states[1].enabled,true);
});

test('actual PATCH handler gates sign-in, validates input and reports missing jobs',async()=>{
 const api=read('src/lib/buzzy/chat.nitro.ts');
 const start=api.indexOf('  if (method === "PATCH" && path.startsWith("/api/buzzy/scheduled/")) {');
 const end=api.indexOf('  if (method === "DELETE" && path.startsWith("/api/buzzy/scheduled/")) {',start);
 assert.ok(start>=0&&end>start);
 const run=vm.runInNewContext('(async({method,path,event,headersFromEvent,getSessionUserFromHeaders,setResponseStatus,getSql,setLocalScheduledEnabled})=>{'+api.slice(start,end)+'})');
 const update=[];
 const input=async(user,id,body)=>{
   const event={code:200,req:{json:async()=>body}};
   const payload=await run({
     method:'PATCH',path:'/api/buzzy/scheduled/'+id,event,headersFromEvent:()=>({}),
     getSessionUserFromHeaders:async()=>user,setResponseStatus:(event,code)=>{event.code=code},
     getSql:async()=>null,setLocalScheduledEnabled:async(_,owner,uncheckedId,enabled)=>{
       update.push([owner,uncheckedId,enabled]);
       return uncheckedId==='sch_owned'?{enabled}:null;
     }
   });
   return [event.code,payload];
 };
 assert.equal((await input(null,'sch_owned',{enabled:true}))[0],401);
 assert.equal((await input({id:'owner'},'sch_owned',{enabled:'true'}))[0],400);
 assert.equal((await input({id:'owner'},'%2F',{enabled:true}))[0],400);
 assert.equal((await input({id:'owner'},'sch_other',{enabled:true}))[0],404);
 assert.equal((await input({id:'owner'},'sch_owned',{enabled:false}))[1].job.enabled,false);
 assert.deepEqual(update,[['owner','sch_other',true],['owner','sch_owned',false]]);
});

test('actual DELETE handler checks sign-in, validates IDs, and reports how many this account deleted',async()=>{
 const src=read('src/lib/buzzy/chat.nitro.ts');
 const a=src.indexOf('  if (method === "DELETE" && path.startsWith("/api/buzzy/scheduled/")) {');
 const z=src.indexOf('  // Cron runner:',a);
 assert.ok(a>=0&&z>a);
 const run=vm.runInNewContext('(async({method,path,event,headersFromEvent,getSessionUserFromHeaders,setResponseStatus,getSql})=>{'+src.slice(a,z)+'})');
 const store=new Map([['sch_mine','alice'],['sch_else','bob']]);
 const sql=async(q,id,owner)=>{
   assert.match(q.join('?'),/WHERE id = \? AND user_id = \? RETURNING id/);
   return store.get(id)===owner&&store.delete(id)?[{id}]:[];
 };
 const call=async(user,id)=>{
   const event={code:200};
   const output=await run({method:'DELETE',path:'/api/buzzy/scheduled/'+id,event,
     headersFromEvent:()=>({}),getSessionUserFromHeaders:async()=>user,setResponseStatus:(e,c)=>{e.code=c},getSql:async()=>sql});
   return [event.code,output.removed];
 };
 assert.deepEqual(await call(null,'sch_mine'),[401,undefined]);
 assert.deepEqual(await call({id:'alice'},'%2F'),[400,undefined]);
 assert.deepEqual(await call({id:'alice'},'sch_else'),[200,0]);
 assert.deepEqual(await call({id:'alice'},'sch_mine'),[200,1]);
 assert.deepEqual(await call({id:'alice'},'sch_mine'),[200,0]);
 assert.equal(store.get('sch_else'),'bob');
});

test('Planner only announces deletion when the server confirms one row',async()=>{
 const a=html.indexOf('  var answer = null;'), z=html.indexOf('  $("askYes").addEventListener',a);
 assert.ok(a>=0&&z>a);
 for(const [response,expected,refresh] of [
   [{ok:true,removed:1},'Deleted.',1],
   [{ok:true,removed:0},'That job is no longer in your Planner.',1],
   [{ok:true},"BeeZilla couldn't confirm the deletion. Refresh your Planner before retrying.",0],
   [{ok:false,error:'Try again later.'},'Try again later.',0]
 ]){
   const seen=[], invokes=[], node={classList:{add(){},remove(){}},focus(){}};
   let loads=0;
   const ctx=vm.createContext({busy:false,$:()=>node,say:message=>seen.push(message),load:()=>{loads++;},
     call:async(...args)=>{invokes.push(args);return response;}});
   vm.runInContext(html.slice(a,z),ctx);
   const first=ctx.askDelete({id:'sch_mine'});
   await ctx.askDelete({id:'sch_other'});
   ctx.answer(true);
   await first;
   assert.equal(seen.at(-1),expected);
   assert.equal(loads,refresh);
   assert.deepEqual(invokes,[['DELETE','/sch_mine']]);
 }
});

test('the deletion dialog focuses Keep it, keeps Tab inside, and restores focus on Escape',async()=>{
 const a=html.indexOf('  var answer = null;'), z=html.indexOf('  document.addEventListener("keydown", deleteDialogKey);',a);
 assert.ok(a>=0&&z>a);
 assert.match(html,/aria-labelledby="askTitle" aria-describedby="askText"/);
 assert.match(html,/setAttribute\("aria-label", "Delete " \+/);
 const document={activeElement:null}, nodes=new Map();
 const $=id=>{
   if(!nodes.has(id))nodes.set(id,{id,focus(){document.activeElement=this;},classList:{add(){},remove(){}},addEventListener(){}});
   return nodes.get(id);
 };
 const ctx=vm.createContext({document,$,busy:false,say(){},load(){},call:async()=>({ok:true,removed:1})});
 vm.runInContext(html.slice(a,z),ctx);
 const opener=$("opener");
 const first=ctx.askDelete({id:'sch_mine'},opener);
 assert.equal(document.activeElement.id,'askNo');
 const key=(key,shiftKey=false)=>{
   let kept=false;ctx.deleteDialogKey({key,shiftKey,preventDefault(){kept=true;}});
   assert.equal(kept,true);
 };
 key('Tab');assert.equal(document.activeElement.id,'askX');
 key('Tab',true);assert.equal(document.activeElement.id,'askNo');
 key('Escape');await first;
 assert.equal(document.activeElement,opener);
 const confirmed=ctx.askDelete({id:'sch_mine'},opener);
 ctx.answer(true);await confirmed;
 assert.equal(document.activeElement.id,'plannerTitle');
});
