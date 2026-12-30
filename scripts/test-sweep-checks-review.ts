import assert from 'node:assert/strict';
import { checkArithmetic } from '../src/lib/buzzy/review';
const wrong = checkArithmetic('- Work $1000\n- Materials $2000\nTotal $300');
assert.equal(wrong?.verdict, 'warning');
assert.match(wrong?.detail ?? '', /3000\.00/);
assert.equal(checkArithmetic('- Work $1,000.50\n- Credit $-200.25\nTotal $800.25')?.verdict, 'verified');
assert.notEqual(checkArithmetic('- Work $1000.5\n- Materials $2000\nTotal $3000')?.verdict, 'verified');
