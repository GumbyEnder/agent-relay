import assert from 'node:assert/strict';
import { publicHeaders } from '../src/lib/buzzy/pageShare';
assert.match(publicHeaders(200, false)['cache-control'], /no-store|no-cache/);
