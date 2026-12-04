import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createJiti } from 'jiti';
process.env.DATABASE_URL = 'test-only'; process.env.BZ_CHAT_KEY = 'test'; process.env.BZ_CHAT_BASE_URL = 'http://127.0.0.1:1/v1';
const original = JSON.parse(readFileSync('scripts/fixtures/orchestration-golden.json','utf8'));
const spec = {...original, nodes:original.nodes.filter(n=>['n_start','n_appr','n_res','n_end'].includes(n.id)), edges:[
 {id:'e1',from:{node:'n_start',port:'out'},to:{node:'n_appr',port:'in'},label:'',condition:null},
 {id:'e2',from:{node:'n_appr',port:'approved'},to:{node:'n_res',port:'in'},label:'',condition:null},
 {id:'e3',from:{node:'n_res',port:'out'},to:{node:'n_end',port:'in'},label:'',condition:null}
]};
spec.nodes.find(n=>n.id==='n_end').config.outputs = {};
let calls = [];
globalThis.fetch = async (_url,opts) => {calls.push(JSON.parse(opts.body));return new Response(JSON.stringify({choices:[{message:{content:'done'}}]}),{status:200});};
const sql = async strings => {
 const q = strings.join('?').replace(/\s+/g,' ');
 if(q.includes('FROM buzzy_graphs WHERE')) return [{id:'g',title:'test',description:null,version:1,spec,thumb_asset_id:null}];
 if(q.includes('SELECT node_key, output') || q.includes('SELECT DISTINCT ON')) return [];
 if(q.includes('SELECT cost_usd::text')) return [{cost:'0'}];
 return [];
};
globalThis.__pgSqlPromise__ = Promise.resolve(sql);
const jiti = createJiti(import.meta.url,{alias:{'@':process.cwd()+'/src'}});
const {validateOrchestration} = await jiti.import('../src/lib/buzzy/orchestration.ts');
const checked = validateOrchestration(spec);
assert.equal(checked.ok,true, JSON.stringify(checked.issues));
const {startRun} = await jiti.import(process.env.FLOWS_APPROVAL_RUNNER || '../src/lib/buzzy/runner.ts');
const result = await startRun('u','g');
assert.equal(result.status,'awaiting_approval');
// n_start is a structural node: since CR-35b it is recorded as skipped and costs no
// model call, so nothing is spent before the gate stops the run.
assert.equal(calls.length,0);
assert.ok(!JSON.stringify(calls).includes('Research'));
