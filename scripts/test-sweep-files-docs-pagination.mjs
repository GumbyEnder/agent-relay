import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const page=readFileSync('public/buzzy/library.html','utf8');
const match=page.match(/async function fwFetchAll\([\s\S]*?\n    }/);
assert.ok(match,'Library must fetch every page');
const source=match[0];
const sandbox={}; vm.createContext(sandbox); vm.runInContext(source,sandbox);
const fetchPage=async url=>{const offset=Number(new URL(url,'https://example.test').searchParams.get('offset'));return {items:Array.from({length:Math.max(0,Math.min(300,301-offset))},(_,i)=>offset+i)};};
const data=await sandbox.fwFetchAll(fetchPage,'/assets?limit=300','items',300);
assert.equal(data.items.length,301); assert.equal(data.items[300],300);

const docs=await sandbox.fwFetchAll(async url=>{const offset=Number(new URL(url,'https://example.test').searchParams.get('offset'));return {documents:Array.from({length:Math.max(0,Math.min(200,201-offset))},(_,i)=>offset+i)};},'/documents','documents',200);
assert.equal(docs.documents.length,201); assert.equal(docs.documents[200],200);
