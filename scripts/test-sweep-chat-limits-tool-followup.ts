import assert from 'node:assert/strict';
import { followUpTools } from '../src/lib/buzzy/chatToolFollowup.ts';
const tools = [{ function: { name: 'web_search' } }, { function: { name: 'read_web_page' } }, { function: { name: 'use_browser' } }];
assert.deepEqual(followUpTools(tools, false, ['web_search']).map(t => t.function.name), ['read_web_page']);
assert.deepEqual(followUpTools(tools, false, ['calculate']), []);
assert.deepEqual(followUpTools(tools, true, []).map(t => t.function.name), ['use_browser']);
// H-10 (room 15720): a comparison ask keeps the calculator for its follow-up
// rounds — one call per leg; an ordinary sum does not.
const calcTools = [...tools, { function: { name: 'calculate' } }];
assert.deepEqual(followUpTools(calcTools, false, ['calculate']).map(t => t.function.name), []);
assert.deepEqual(followUpTools(calcTools, false, ['calculate'], true).map(t => t.function.name), ['calculate']);
