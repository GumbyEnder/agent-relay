import assert from 'node:assert/strict';
import { cleanWhiteboard } from '../src/lib/buzzy/whiteboards';
import { NODE_TEXT_MAX } from '../src/lib/buzzy/boardNodes';
for (const [field, value] of [['drawing', JSON.stringify(['x'.repeat(150001)])], ['node', JSON.stringify({purpose:'x'.repeat(NODE_TEXT_MAX)})]] as const) {
  const result = cleanWhiteboard({cards:[{id:'a', kind:field === 'node' ? 'api' : 'sketch', [field]:value}], links:[]});
  assert.equal(result.ok, false, `${field} must be refused`);
  if (!result.ok) assert.equal(result.status, 413);
}
console.log('oversized JSON fields refused');
