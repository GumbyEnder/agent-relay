import assert from 'node:assert/strict';
import { sanitizeMemoryText } from '../src/lib/buzzy/sanitizer';
assert.equal(sanitizeMemoryText('wallet\nkeep this\nand this'), '[redacted]\nkeep this\nand this');
assert.equal(sanitizeMemoryText('wallet\ntranscript\nkeep\nwallet\nend'), '[redacted]\n[redacted]\nkeep\n[redacted]\nend');
