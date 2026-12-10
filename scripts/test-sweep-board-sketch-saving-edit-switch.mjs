import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const s=readFileSync(process.env.BOARD_SOURCE || 'public/buzzy/whiteboard.js','utf8');
const code=s.slice(s.indexOf('    var editor = null;'),s.indexOf('    // ── Lines ──'));
let elements=[], persisted=0;
function element(tag, cls) { const e={tag,cls,style:{},children:[],value:'',appendChild(x){this.children.push(x)},setAttribute(){},addEventListener(){},focus(){},remove(){},getBoundingClientRect(){return {right:20,left:0,top:10,width:900,height:700}}}; elements.push(e);return e; }
const cards={a:{id:'a',title:'First',body:'old'},b:{id:'b',title:'Second',body:''}};
const nodes={a:element('div'),b:element('div')}; const body=element('div');
const ctx=vm.createContext({el:element,kindOf(){return 'note'},NODE_KINDS:{},KIND_LABEL:{note:'Note'},roleOf(){return ''},icon(){return element('icon')},nodes,body,bar:{offsetLeft:0,offsetWidth:50},clamp:(x,min,max)=>Math.max(min,Math.min(max,x)),snapshot(){},fillCard(){},drawLinks(){},persist(){persisted++},stopDictation(){},blankStep:null,cardById:id=>cards[id],removeCards(){},say(){},openNode(){}});
vm.runInContext(code,ctx);ctx.openEditor(cards.a);
elements.find(e=>e.cls==='wb-ed-body').value='unfinished text';
ctx.openEditor(cards.b);
assert.equal(cards.a.body,'unfinished text');assert.equal(cards.a.user,true);assert.equal(persisted,1);
console.log('opening another card commits the actual editor draft');
ctx.openEditor(cards.a); elements.filter(e=>e.cls==='wb-ed-body').at(-1).value='draft before More';
// The More list became the tool groups' options beside the rail (2026-12-05): opening a group's
// options is the same moment, and must commit the draft the same way.
Object.assign(ctx,{hist:{},keyList:{},closeSell(){},groupById:{agent:{id:'agent',name:'Agent',tools:[]}},flyTitle:{},fly:{hidden:true,style:{},classList:{toggle(){}},setAttribute(){}},flyList:{textContent:'',appendChild(){},querySelector(){return null}},flyItem(){return {}},paintFly(){},flyEsc(){},toolBtns:{},placeFly(){},document:{addEventListener(){}},window:{},});
vm.runInContext(s.slice(s.indexOf('    function openFly('),s.indexOf('    function closeFly()')),ctx);ctx.openFly('agent');
assert.equal(cards.a.body,'draft before More');assert.equal(ctx.fly.hidden,false);
console.log("opening a tool group's options commits the actual editor draft");
