import assert from 'node:assert/strict';
import { renderTextPdf } from '../src/lib/buzzy/pdf';
const out = Buffer.from(renderTextPdf('Title', '‘’“”–—€…•™ 東京')).toString('latin1');
assert.ok(out.includes(String.fromCharCode(0x91,0x92,0x93,0x94,0x96,0x97,0x80,0x85,0x95,0x99) + ' ??'));
