import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const page = readFileSync('public/buzzy/talk.html','utf8');
const approval = page.slice(page.indexOf('function onApproveDraft()'), page.indexOf('function onDraftSend()'));
assert.match(approval, /if\s*\(!response\.ok\)/);
assert.ok(approval.indexOf('chatState.approvedText = text') > approval.indexOf('if (!response.ok)'));
assert.match(approval, /catch\s*\(/);
