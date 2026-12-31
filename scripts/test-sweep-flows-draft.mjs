import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync('public/buzzy/orchestrate.html','utf8');
const extract = (from,to) => source.slice(source.indexOf(from), source.indexOf(to,source.indexOf(from)));
const entries = new Map();
const storage = {setItem:(k,v)=>entries.set(k,v), getItem:k=>entries.get(k) ?? null, removeItem:k=>entries.delete(k)};
const elements = { '#btnSave':{disabled:false}, '#verSel':{style:{}} };
let nextResponse;
const ctx = vm.createContext({
 localStorage:storage, spec:{name:'draft',nodes:[],edges:[]}, graphId:'g', graphVersion:2,
 canonicalSpec:JSON.stringify, validate:s=>({ok:true,spec:s,issues:[]}),
 $:s=>elements[s] || {}, statusEl:{}, fetch:async()=>({ok:true,json:async()=>nextResponse}),
 syncDeleteBtn(){}, commit(){}, fit(){}, verNote(){}, loadVersions(){}, clearTimeout(){}, setTimeout(fn){fn();return 1;}, saveTimer:0,
 window:{history:{replaceState(){}}}, history:[],redo:[],selected:[], lastCanon:'', encodeURIComponent, JSON
});
vm.runInContext(extract('  function scheduleSave()', '  // ── geometry'),ctx);
vm.runInContext(extract('  async function saveToAccount()', '  async function loadVersions()'),ctx);
vm.runInContext(extract('  async function openGraph(', '  async function openRevision('),ctx);
ctx.scheduleSave();
const draft = JSON.parse(entries.get('bz_orch_spec:g'));
assert.equal(draft.graphId,'g'); assert.equal(draft.baseVersion,2); assert.equal(draft.spec.name,'draft');
nextResponse = {ok:true,graph:{id:'g',version:2,spec:{name:'account',nodes:[],edges:[]}}};
await ctx.openGraph('g',draft); assert.equal(ctx.spec.name,'draft');
const invalid = {...draft, spec:{name:'unfinished',nodes:[{id:'partial'}],edges:[]}};
await ctx.openGraph('g',invalid); assert.equal(ctx.spec.nodes[0].id,'partial');
nextResponse.graph.version=3;
await ctx.openGraph('g',draft); assert.equal(ctx.spec.name,'account'); assert.match(ctx.statusEl.textContent,/Unsaved edits from an older version were not restored/);
assert.equal(JSON.parse(entries.get('bz_orch_spec:g')).spec.name,'draft');
nextResponse = {ok:true,id:'g',version:4,spec:{name:'account',nodes:[],edges:[]}};
await ctx.saveToAccount(); assert.equal(entries.has('bz_orch_spec:g'),false);
assert.ok(source.includes('booted.spec') && source.includes('spec = v.ok ? v.spec : bootSpec'));
