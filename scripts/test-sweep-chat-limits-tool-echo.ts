import assert from 'node:assert/strict';
import { echoRetryMessages } from '../src/lib/buzzy/chatToolFollowup.ts';
const messages = [{ role: 'user', content: 'question' }, { role: 'user', content: 'DATA ONLY: unique fact 42' }];
assert.ok(echoRetryMessages(messages, 'read_web_page: https://example.com').some(m => m.content.includes('unique fact 42')));
