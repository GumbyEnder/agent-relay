import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { saveProfile, getProfile } from '../src/lib/buzzy/profile';
async function main() {
 const db = new PGlite();
 await db.exec('CREATE TABLE buzzy_user_memory (user_id text, job_id text, key text, value text, updated_at text)');
 const sql = {query: async (q:string, p:unknown[]) => (await db.query(q,p)).rows} as any;
 await saveProfile(sql,'u',{business_name:'Old',tone:'Kind'});
 await saveProfile(sql,'u',{business_name:' '});
 const p = await getProfile(sql,'u');
 assert.equal(p.fields.business_name, undefined); assert.equal(p.fields.tone.value,'Kind');
 assert.match(readFileSync('public/buzzy/profile.html','utf8'), /if \(el\) fields\[f\.id\] = el\.value\.trim\(\)/);
 await db.close();
}
main().catch(e=>{console.error(e);process.exitCode=1});
