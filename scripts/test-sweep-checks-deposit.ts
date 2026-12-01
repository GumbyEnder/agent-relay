import assert from 'node:assert/strict';
import { scanQuote } from '../src/lib/buzzy/quoteCheck';
assert.ok(scanQuote('quote', 'Deposit: $5,000 (50%) due before work starts.').findings.some(f => f.risk === 'deposit'));
assert.ok(!scanQuote('quote', 'Deposit: $5,000 (50%) refundable if cancelled.').findings.some(f => f.risk === 'deposit'));
