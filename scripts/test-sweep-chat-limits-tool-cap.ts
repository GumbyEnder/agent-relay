import assert from 'node:assert/strict';
import { pendingToolError } from '../src/lib/buzzy/chatToolFollowup.ts';
assert.ok(pendingToolError([{ name: 'use_browser' }], ''));
assert.ok(pendingToolError([{ name: 'use_browser' }], '   '));
assert.equal(pendingToolError([{ name: 'use_browser' }], 'Completed five steps.'), null);
assert.equal(pendingToolError([], ''), null);
