import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const source = readFileSync("public/buzzy/talk.html", "utf8");
assert.ok(source.includes('err.status = res.status;'), 'err.status = res.status;');
assert.ok(source.includes('err.code = j && j.code;'), 'err.code = j && j.code;');
assert.ok(source.includes('err.status === 401'), 'err.status === 401');
assert.ok(source.includes('err.status === 402 || err.status === 429'), 'err.status === 402 || err.status === 429');
console.log("PASS http-errors");
import vm from 'node:vm';
for (const status of [401, 402, 429]) {
  const c = { fetch: async () => ({ok:false,status,headers:{get:()=>''},json:async()=>({error:'specific',code:status===401?'signed_out':'quota'})}), CHAT_BASE:'/', longTurnClock:()=>({signal:null,done(){}}), getAuthHeaders:()=>({}), window:{} };
  vm.createContext(c);
  vm.runInContext(source.slice(source.indexOf('    function streamTextTurn('), source.indexOf('    function draftBodyEl()')), c);
  await assert.rejects(c.streamTextTurn({}, {}, 0), e => e.status===status && e.message==='specific' && e.code===(status===401?'signed_out':'quota'));
}
for (const status of [401,402,429]) {
  const input={value:'please help',focus(){}}, send={}, errorBox={textContent:'',children:[],classList:{remove(){}},appendChild(a){this.children.push(a);}};
  let removed=0, cleared=0;
  const container={insertBefore(el){el.parentNode=this;},removeChild(el){removed++;el.parentNode=null;}};
  const elements={chatInput:input,chatSend:send,chatMessages:container,chatError:errorBox};
  const c={document:{getElementById:id=>elements[id],createElement:()=>({})},window:{},chatEpoch:0,chatState:{sessionId:'session',messages:[]},bzTakeView:()=>null,readThisBody:()=>null,ensureChatSession:async()=>{},bzAgent:null,pendingChoice:null,setChatMascot(){},renderChatMessages(){},announceChatReply(){},setInterval:()=>1,clearInterval(){cleared++;},voice:{turnSeq:0},crypto:{randomUUID:()=> 'abc'},activeCompanyId:()=>null,selectedModel:()=>null,performance:{now:()=>0},ReadableStream,streamTextTurn:async()=>{const e=new Error('server');e.status=status;e.code=status===401?'signed_out':'quota';throw e;}};
  vm.createContext(c);
  vm.runInContext(source.slice(source.indexOf('    var pendingExecute = false;'),source.indexOf('    // ── Plan handed over from Orchestrate')),c);
  await c.sendChatMessage();
  assert.equal(input.value,'please help'); assert.equal(input.disabled,status===401); assert.equal(send.disabled,status===401);
  assert.match(errorBox.textContent,status===401?/sign in/i:/Honey Drops/); assert.equal(errorBox.children[0].href,status===401?'/buzzy/landing':'/buzzy/wallet');
  assert.equal(removed,1); assert.ok(cleared>0);
}
