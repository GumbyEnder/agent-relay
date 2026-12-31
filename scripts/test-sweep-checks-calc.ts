import assert from 'node:assert/strict';
import { calculate } from '../src/lib/buzzy/calc';
const small = calculate('1/10000000');
assert.ok(small.ok && small.value === 0.0000001);
const decimal = calculate('0.1+0.2');
assert.ok(decimal.ok && decimal.value === 0.3);
for (const expression of ['9007199254740993-9007199254740992', '9007199254740991+1', '9007199254740991*2']) {
  const result = calculate(expression);
  assert.ok(!result.ok && /precision/i.test(result.error), expression);
}
