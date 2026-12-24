import assert from 'node:assert/strict';
import { chatCompletionStream } from '../src/lib/buzzy/llm.ts';

async function main() {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')) as typeof fetch;
    await assert.rejects(chatCompletionStream([{ role: 'user', content: 'hi' }], {}, () => {}), /interrupt/i);
    globalThis.fetch = (async () => new Response('data: {"choices":[{"delta":{"content":"complete"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')) as typeof fetch;
    assert.equal((await chatCompletionStream([{ role: 'user', content: 'hi' }], {}, () => {})).content, 'complete');
  } finally { globalThis.fetch = original; }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
