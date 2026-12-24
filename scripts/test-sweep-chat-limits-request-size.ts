import assert from 'node:assert/strict';
import { readChatBody, CHAT_BODY_MAX_BYTES, CHAT_MESSAGE_MAX_CHARS, ChatBodyTooLarge } from '../src/lib/buzzy/chatBody.ts';
async function main() {
  const read = (body: string, headers: Record<string, string> = {}) => readChatBody(new Request('http://local.test', { method: 'POST', body, headers }));
  assert.equal(String((await read(JSON.stringify({message: 'a'.repeat(80000)}))).message).length, 80000);
  assert.equal(String((await read(JSON.stringify({message: 'a'.repeat(CHAT_MESSAGE_MAX_CHARS)}))).message).length, CHAT_MESSAGE_MAX_CHARS);
  await assert.rejects(read(JSON.stringify({message: 'a'.repeat(CHAT_MESSAGE_MAX_CHARS + 1)})), ChatBodyTooLarge);
  await assert.rejects(read(' '.repeat(CHAT_BODY_MAX_BYTES + 1)), ChatBodyTooLarge);
  await assert.rejects(read('{}', {'content-length': String(CHAT_BODY_MAX_BYTES + 1)}), ChatBodyTooLarge);
  const bytes = new TextEncoder().encode('é'.repeat(Math.floor(CHAT_BODY_MAX_BYTES / 2) + 1));
  const stream = new ReadableStream<Uint8Array>({start(c) { c.enqueue(bytes); c.close(); }});
  await assert.rejects(readChatBody(new Request('http://local.test', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)), ChatBodyTooLarge);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
