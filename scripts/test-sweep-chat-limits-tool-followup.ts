import assert from 'node:assert/strict';
import { followUpTools } from '../src/lib/buzzy/chatToolFollowup.ts';
const tools = [{ function: { name: 'web_search' } }, { function: { name: 'read_web_page' } }, { function: { name: 'use_browser' } }];
assert.deepEqual(followUpTools(tools, false, ['web_search']).map(t => t.function.name), ['read_web_page']);
assert.deepEqual(followUpTools(tools, false, ['calculate']), []);
assert.deepEqual(followUpTools(tools, true, []).map(t => t.function.name), ['use_browser']);
