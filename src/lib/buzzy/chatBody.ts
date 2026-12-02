export const CHAT_BODY_MAX_BYTES = 2 * 1024 * 1024;
export const CHAT_MESSAGE_MAX_CHARS = 200_000;
export class ChatBodyTooLarge extends Error {}

export async function readChatBody(req: Request): Promise<Record<string, unknown>> {
  const length = Number(req.headers.get('content-length'));
  if (length > CHAT_BODY_MAX_BYTES) throw new ChatBodyTooLarge();
  if (!req.body) return {};
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > CHAT_BODY_MAX_BYTES) {
        void reader.cancel().catch(() => {});
        throw new ChatBodyTooLarge();
      }
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  const parsed = JSON.parse(text);
  const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  if (typeof body.message === 'string' && body.message.length > CHAT_MESSAGE_MAX_CHARS) throw new ChatBodyTooLarge();
  return body;
}
