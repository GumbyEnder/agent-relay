import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source=readFileSync('public/buzzy/talk.html','utf8');
for (const outcome of ['401','network','success']) {
  let resolve, renders=0, hidden=false; const pending=new Promise(r=>resolve=r), errors=[];
  const state={slots:{scope:'old'},messages:[],sessionId:'one'};
  const els={chatInput:{},chatSend:{},chatError:{textContent:'',classList:{remove(){errors.push('visible');},add(){hidden=true;}}}};
  const c={chatState:state, chatEpoch:0, document:{getElementById:id=>els[id]},setBriefEditWidth(){},renderSlotChecklist(){renders++;},renderChatMessages(){},SLOT_LABELS:{scope:'Scope'},CHAT_BASE:'/chat',activeCompanyId:()=>null,selectedModel:()=>null,fetch:()=>outcome==='network'?Promise.reject(new Error('offline')):pending};
  vm.createContext(c); vm.runInContext(source.slice(source.indexOf('    function saveSlotEdit('),source.indexOf('    // ── Voice: optional')),c);
  c.saveSlotEdit('scope','new');
  assert.equal(state.slots.scope,'old','unconfirmed edit must not appear saved');
  if(outcome!=='network') resolve({ok:outcome==='success',status:outcome==='401'?401:200,json:async()=>outcome==='success'?{ok:true,slots:{scope:'new'}}:{error:'Sign in required',code:'signed_out'}});
  await new Promise(r=>setImmediate(r));
  if(outcome==='success') {assert.equal(state.slots.scope,'new');assert.equal(state.messages.length,1);assert.ok(hidden);}
  else {assert.equal(state.slots.scope,'old'); assert.equal(state.messages.length,0);assert.equal(renders,0);assert.ok(errors.length);assert.match(els.chatError.textContent,/not sav|couldn.t sav/i);}
}
console.log('PASS decision save');
