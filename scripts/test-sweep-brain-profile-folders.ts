import assert from 'node:assert/strict';
import { botFolders } from '../src/lib/buzzy/brain';
const folders = botFolders([{id:'one',name:'A'}, {id:'two',name:'A-1234'}, {id:'three1234',name:'A'}]);
assert.equal(new Set(folders.values()).size, folders.size);
