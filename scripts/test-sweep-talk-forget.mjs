import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const source = readFileSync("public/buzzy/remember.html", "utf8");
assert.ok(source.includes('await fetch("/api/buzzy/memory"'), 'await fetch("/api/buzzy/memory"');
assert.ok(source.includes('if (!response.ok) throw'), 'if (!response.ok) throw');
assert.ok(source.includes('Could not forget this job'), 'Could not forget this job');
console.log("PASS forget");
import vm from 'node:vm';
for (const ok of [false, true]) {
  const state = {id:'job',answers:{name:'kept'},skipped:{x:true},q:1};
  let redraw = 0, error;
  const button = {disabled:false,parentNode:{appendChild(el){error=el;}}};
  const context = {state, fetch:async()=>({ok}), document:{getElementById(id){return id==='forgetJob'?button:error;},createElement(){return {};}}, goRemember(){redraw++;}};
  vm.createContext(context);
  const start = source.indexOf('      document.getElementById("forgetJob").onclick = async () => {');
  const end = source.indexOf('      document.getElementById("back").onclick', start);
  vm.runInContext(source.slice(start,end),context);
  await button.onclick();
  assert.equal(redraw,ok?1:0);
  assert.equal(state.answers.name,ok?undefined:'kept');
  if (!ok) assert.match(error.textContent,/Could not forget/);
}
