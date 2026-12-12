import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const source = readFileSync("public/buzzy/talk.html", "utf8");
assert.ok(source.includes('clearInterval(elapsedTimer);'), 'clearInterval(elapsedTimer);');
assert.ok(source.includes('turnClock.done();'), 'turnClock.done();');
assert.ok(source.includes('if (liveBubble && liveBubble.parentNode) liveBubble.parentNode.removeChild(liveBubble);'), 'if (liveBubble && liveBubble.parentNode) liveBubble.parentNode.removeChild(liveBubble);');
console.log("PASS stream-cleanup");

assert.ok(source.includes("clearInterval(elapsedTimer);\n        if (thinkingEl.parentNode)"));
import vm from 'node:vm';
for (const mode of ['event', 'read']) {
  let removed = 0, stopped = 0, reads = 0;
  const bubble = { parentNode: { removeChild() { removed++; } } };
  const frame = new TextEncoder().encode('event: text\ndata: {"t":"hello"}\n\n' + (mode === 'event' ? 'event: error\ndata: {"error":"failed"}\n\n' : ''));
  const context = { fetch: async () => ({ok:true, headers:{get:()=> 'text/event-stream'},body:{getReader:()=>({read: async () => { if (!reads++) return {value:frame}; throw new Error('disconnected'); }})}}), CHAT_BASE:'/', longTurnClock:()=>({signal:null,heard(){},done(){stopped++;},stretch(){}}), getAuthHeaders:()=>({}), TextDecoder, document:{createElement:()=>bubble}, mountLiveBubble(){}, settleLiveTalk(){}, performance:{now:()=>0}, window:{} };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('    function streamTextTurn('), source.indexOf('    function draftBodyEl()')), context);
  await assert.rejects(context.streamTextTurn({}, {}, 0));
  assert.equal(removed,1); assert.ok(stopped > 0);
}
{
  let stages=0, reads=0;
  const frame = new TextEncoder().encode('event: stage\ndata: {"label":"old"}\n\nevent: done\ndata: {"ok":true}\n\n');
  const c={fetch:async()=>({ok:true,body:{getReader:()=>({read:async()=>reads++?{done:true}:{value:frame}})}}),CHAT_BASE:'/',longTurnClock:()=>({signal:null,heard(){},done(){},stretch(){}}),getAuthHeaders:()=>({}),TextDecoder,window:{__bzStage(){stages++;}},document:{},performance:{now:()=>0}};
  // MK-04/M-17/M-18: streamVoiceTurn's finally hands the status line back
  // through paintVoice (voice.progress is the tool line it owned this turn).
  c.voice={progress:""}; c.paintVoice=()=>{};
  vm.createContext(c);
  vm.runInContext(source.slice(source.indexOf('    function streamVoiceTurn('),source.indexOf('    // Typed turns stream')),c);
  await c.streamVoiceTurn({}, {}, 0, 1, ()=>false);
  assert.equal(stages,0);
}
