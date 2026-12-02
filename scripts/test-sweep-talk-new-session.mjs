import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source=readFileSync('public/buzzy/talk.html','utf8');
for (const response of [{ok:false,status:400,data:{error:'Invalid company'}},{ok:true,status:200,data:{}},{ok:true,status:200,data:{session:{id:'new'}}}]) {
 const old={sessionId:'old',messages:[{content:'keep'}],slots:{},userId:'u'}; let epoch=0, storage='old',shown=0; const error={textContent:'',classList:{remove(){shown++;},add(){}}};
 const c={chatState:old,window:{},SESSIONS_BASE:'/sessions',fetch:async()=>({ok:response.ok,status:response.status,json:async()=>response.data}),localStorage:{setItem(k,v){storage=v;},removeItem(){storage=null;}},advanceChatEpoch(){epoch++;},paperLoad:0,renderPaper(){},bzJobUrl(){},document:{getElementById:()=>error},closeSessionsDrawer(){},showChatScreen(){}};
 vm.createContext(c);vm.runInContext(source.slice(source.indexOf('    function startNewChat()'),source.indexOf('    document.getElementById("newChatBtn").onclick')),c);
 await c.startNewChat();
 if(response.data.session){assert.equal(c.chatState.sessionId,'new');assert.equal(epoch,1);}
 else {assert.equal(c.chatState,old);assert.equal(storage,'old');assert.equal(epoch,0);assert.ok(shown);assert.match(error.textContent,/couldn.t start/i); if(response.data.error) assert.match(error.textContent,/Invalid company/);}
}
console.log('PASS new session');
