import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const page = readFileSync('public/buzzy/talk.html', 'utf8');
const sizeError = 'This message is too large. Please shorten it and try again.';
for (const [name, end] of [['streamVoiceTurn', '    // Typed turns stream'], ['streamTextTurn', '    // The Talk bar']]) {
  const start = page.indexOf('    function ' + name + '(');
  const next = page.indexOf('\n    function ', start + 15);
  assert.ok(start >= 0 && next > start, name);
  const script = page.slice(start, next);
  const context = { fetch: async () => new Response(JSON.stringify({ok:false, error:sizeError}), {status:413, headers:{'Content-Type':'application/json'}}), Response, CHAT_BASE:'/api/buzzy/chat', getAuthHeaders:()=>({}), longTurnClock:()=>({signal:undefined,done(){}}), ReadableStream, TextDecoder };
  vm.createContext(context); vm.runInContext(script, context);
  const result = await context[name]({}, {}, 0);
  assert.equal(result.error, sizeError);
}
