import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
process.env.DATABASE_URL = 'test-only';
process.env.BZ_CHAT_KEY = 'test';
process.env.BZ_CHAT_BASE_URL = 'http://127.0.0.1:1/v1';
const spec = {title:'test', nodes:[{key:'gate',kind:'gate'},{key:'next',kind:'agent'}], edges:[], order:['gate','next']};
let status = 'awaiting_approval', reads = 0, release;
const barrier = new Promise(r => {release = r});
let calls = 0;
globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({choices:[{message:{content:'done'}}]}), {status:200}); };
const sql = async (strings, ...values) => {
 const q = strings.join('?').replace(/\s+/g,' ');
 if (q.includes('SELECT status, spec FROM buzzy_graph_runs')) { const result = [{status, spec}]; if (++reads === 2) release(); await barrier; return result; }
 if (q.includes("SET status = 'running'") && q.includes('RETURNING')) { if (status !== 'awaiting_approval') return []; status = 'running'; return [{id:'r'}]; }
 if (q.includes('SELECT node_key FROM buzzy_graph_node_results')) return [];
 if (q.includes('SELECT DISTINCT ON') || q.includes('SELECT node_key, output')) return [];
 if (q.includes('SELECT cost_usd::text')) return [{cost:'0'}];
 if (q.includes('SELECT model FROM')) return [];
 if (q.includes("UPDATE buzzy_graph_runs SET status = 'done'")) status = 'done';
 return [];
};
globalThis.__pgSqlPromise__ = Promise.resolve(sql);
const { resumeRun } = await createJiti(import.meta.url,{alias:{'@':process.cwd()+'/src'}}).import(process.env.FLOWS_RUNNER_MODULE || '../src/lib/buzzy/runner.ts');
const results = await Promise.allSettled([resumeRun('u','r'), resumeRun('u','r')]);
assert.equal(results.filter(r=>r.status === 'fulfilled').length, 1);
assert.equal(calls, 1);
