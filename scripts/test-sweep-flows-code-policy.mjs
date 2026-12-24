import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const {authorizedByWords, doorFor} = await createJiti(import.meta.url).import('../src/lib/buzzy/codeMonkey.ts');
for (const text of ['Do not publish it until I approve it.', "Don't publish it.", 'Never publish it.', 'If I approve, publish it.', 'Maybe publish it.', 'Should we publish it?', 'The customer said "publish it".', "The customer said 'publish it'."]) assert.equal(authorizedByWords(text,'publish'),null,text);
assert.ok(authorizedByWords('Please publish it on itch.io.','publish'));
const door = doorFor({title:'Send customers their receipts and charge their cards',shows:'customers get receipts',doneWhen:[]});
assert.equal(door.door,'one-way');
assert.deepEqual(door.kinds,['message','money']);
