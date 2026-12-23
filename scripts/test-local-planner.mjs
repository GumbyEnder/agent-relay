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

// No network or scheduler: pass synthetic replies to the real Planner entry point.
async function readPlanner(rows) {
 const calls=[];
 class El {
  constructor(tag) {
   this.tag=tag; this.children=[]; this.attrs={}; this.events={}; this.value="";
   const classes=new Set();
   this.classList={add:k=>classes.add(k),remove:k=>classes.delete(k),toggle:(k,on)=>on?classes.add(k):classes.delete(k),contains:k=>classes.has(k)};
  }
  addEventListener(type,fn){this.events[type]=fn;}
  setAttribute(key,value){this.attrs[key]=value;}
  getAttribute(key){return this.attrs[key];}
  set textContent(value){this.value=value;this.children=[];}
  get textContent(){return this.value+this.children.map(c=>c.textContent).join(" ");}
  set innerHTML(_){assert.fail("Job instructions must stay plain text.");}
  appendChild(el){this.children.push(el);}
 }
 const ids=Object.fromEntries([...html.matchAll(/\bid="([\w-]+)"/g)].map(m=>[m[1],new El("div")]));
 const document={getElementById:id=>ids[id],createElement:tag=>new El(tag),addEventListener(){}};
 const replies=[];
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 const fetch=(path,options)=>{
  calls.push([options.method,path]);
  return new Promise(resolve=>replies.push((data,status)=>resolve({status,json:async()=>data})));
 };
 const reply=async(data,status=200)=>{
  assert.ok(replies.length,"Expected a pending Planner request");
  replies.shift()(data,status);
  await flush();
 };
 const src=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 vm.runInNewContext(src,{document,fetch});
 await reply({ok:true,scheduled:rows});
 return {rows:ids.jobs.children,calls,ids,reply};
}

test("same-name jobs have distinct keyboard disclosures, with instructions hidden until opened",async()=>{
 const common={name:"Weekly notes",enabled:true,cadence:"weekly",last_result:"draft created: sched_111"};
 const first="Summarize invoices.\n<img src='private' onerror='throw 1'>";
 const second="Summarize meeting notes.";
 const f=await readPlanner([{...common,id:"sch_a",prompt:first},{...common,id:"sch_b",prompt:second}]);
 const [a,b]=f.rows.map(row=>row.children.find(c=>c.tag==="details"));
 assert.ok(a&&b);
 assert.equal(a.children[0].tag,"summary");
 assert.equal(a.children[0].textContent,"What this job does");
 assert.equal(a.children[0].getAttribute("aria-label"),"What this job does: Weekly notes (job 1 of 2)");
 assert.equal(b.children[0].getAttribute("aria-label"),"What this job does: Weekly notes (job 2 of 2)");
 assert.equal(a.children[1].tabIndex,0);
 assert.equal(a.children[1].textContent,"");
 assert.equal(b.children[1].textContent,"");
 a.open=true; a.events.toggle();
 assert.equal(a.children[1].textContent,first);
 assert.equal(a.children[1].children.length,0);
 assert.equal(b.children[1].textContent,"");
 assert.doesNotMatch(f.rows[0].getAttribute("data-bz-card"),/invoices|private|sched_111/);
 a.open=false; a.events.toggle();
 assert.equal(a.children[1].textContent,"");
 b.open=true; b.events.toggle();
 assert.equal(b.children[1].textContent,second);
 assert.deepEqual(f.calls,[["GET","/api/buzzy/scheduled"]]);
});

test("paused, long and missing job instructions never turn into raw errors or actions",async()=>{
 const saved="A".repeat(1996)+" end";
 const f=await readPlanner([saved,null,"  ",{private:"hidden"}].map((prompt,i)=>({
  name:"Notes",id:"sch_"+i,enabled:false,cadence:"daily",last_result:"run threw: private error",prompt
 })));
 for(const [index,row] of f.rows.entries()){
  const detail=row.children.find(c=>c.tag==="details");
  detail.open=true; detail.events.toggle();
  assert.equal(detail.children[1].textContent,index===0?saved:"No instructions were saved for this job.");
  assert.doesNotMatch(row.textContent,/private error|hidden/);
  assert.match(row.textContent,/Last run didn't finish/);
 }
 assert.deepEqual(f.calls,[["GET","/api/buzzy/scheduled"]]);
});

const daily={name:"Morning",id:"sch_one",enabled:true,cadence:"daily",prompt:"Fixture only"};
const listPath="/api/buzzy/scheduled";
const toggle=f=>f.ids.jobs.children[0].children.at(-1).children[0];
test("a missing job is rechecked, not left actionable after a failed pause",async()=>{
 const f=await readPlanner([daily]);
 toggle(f).events.click();
 await f.reply({ok:false,code:"not_found",error:"That scheduled job wasn't found."},404);
 assert.deepEqual(f.calls,[["GET",listPath],["PATCH",listPath+"/sch_one"],["GET",listPath]]);
 assert.equal(f.ids.jobs.children.length,0);
 await f.reply({ok:true,scheduled:[]});
 assert.equal(f.ids.jobs.children.length,0);
 assert.doesNotMatch(f.ids.note.className,/good/);
});
test("a signed-out resume removes private rows without a retry",async()=>{
 const f=await readPlanner([{...daily,enabled:false}]);
 toggle(f).events.click();
 await f.reply({error:"Sign in required"},401);
 assert.equal(f.ids.jobs.children.length,0);
 assert.ok(f.ids.jobsCard.classList.contains("hidden"));
 assert.equal(f.calls.length,2);
});
test("pause and resume need a matching response and a current list before success",async()=>{
 for (const enabled of [false,true]){
  const before={...daily,enabled:!enabled}, after={...daily,enabled};
  for (const job of [undefined,{...after,id:"sch_other"},before,after]){
   const f=await readPlanner([before]);
   toggle(f).events.click();
   await f.reply({ok:true,job});
   assert.doesNotMatch(f.ids.note.className,/good/);
   assert.equal(f.ids.jobs.children.length,0);
   await f.reply({ok:true,scheduled:[after]});
   assert.equal(f.ids.note.className==="note good",job===after);
   assert.equal(toggle(f).textContent,enabled?"Pause":"Turn back on");
   assert.equal(f.calls.length,3);
  }
  const f=await readPlanner([before]);
  toggle(f).events.click();
  await f.reply({ok:true,job:after});
  await f.reply({ok:true,scheduled:[before]});
  assert.doesNotMatch(f.ids.note.className,/good/);
  assert.equal(toggle(f).textContent,enabled?"Turn back on":"Pause");
 }
});
test("a failed refresh drops stale rows and retries only the read",async()=>{
 const f=await readPlanner([daily]);
 toggle(f).events.click();
 const paused={...daily,enabled:false};
 await f.reply({ok:true,job:paused});
 await f.reply({ok:false,error:"internal failure"},500);
 assert.equal(f.ids.jobs.children.length,0);
 assert.doesNotMatch(f.ids.note.textContent,/internal failure/);
 assert.match(f.ids.note.className,/bad/);
 assert.ok(!f.ids.retryJobs.classList.contains("hidden"));
 f.ids.retryJobs.events.click();
 await f.reply({ok:true,scheduled:[paused]});
 assert.ok(f.ids.retryJobs.classList.contains("hidden"));
 assert.equal(toggle(f).textContent,"Turn back on");
 assert.deepEqual(f.calls.map(c=>c[0]),["GET","PATCH","GET","GET"]);
});
test("an unsuccessful pause response rechecks status instead of replaying the change",async()=>{
 const f=await readPlanner([daily]);
 toggle(f).events.click();
 await f.reply({error:"private failure"},500);
 await f.reply({ok:true,scheduled:[{...daily,enabled:false}]});
 assert.equal(toggle(f).textContent,"Turn back on");
 assert.match(f.ids.note.className,/bad/);
 assert.doesNotMatch(f.ids.note.textContent,/private failure/);
 assert.deepEqual(f.calls.map(c=>c[0]),["GET","PATCH","GET"]);
});
test("late replies after leaving Planner cannot update another page",async()=>{
 for(const pending of ["PATCH","GET"]){
  const f=await readPlanner([daily]);
  toggle(f).events.click();
  const paused={...daily,enabled:false};
  if(pending==="GET") await f.reply({ok:true,job:paused});
  f.ids.jobsCard={}; // Soft navigation replaced the original Planner.
  f.ids.note.textContent="New Planner";
  f.ids.jobs.textContent="New job";
  const calls=f.calls.length;
  await f.reply({ok:true,job:paused,scheduled:[paused]});
  assert.equal(f.ids.note.textContent,"New Planner");
  assert.equal(f.ids.jobs.textContent,"New job");
  assert.equal(f.calls.length,calls);
 }
});
