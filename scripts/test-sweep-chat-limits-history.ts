import assert from 'node:assert/strict';
import { compactHistory, estimateTokens } from '../src/lib/buzzy/context.ts';
const short = [{role:'user', content:'A'.repeat(4000)}, {role:'assistant', content:'B'.repeat(3000)}];
const result = compactHistory(short, 200, 6);
assert.equal(result.compacted, true);
assert.ok(estimateTokens(result.messages) <= 200);
assert.ok(result.messages.some(m => /summarized|truncat/i.test(m.content)));
assert.deepEqual(compactHistory([{role:'user', content:'hello'}], 200).messages, [{role:'user', content:'hello'}]);
