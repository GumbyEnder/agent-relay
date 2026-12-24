/**
 * What a door on the open internet needs before it does any work: a limit on how much it reads, and on
 * how many it serves at once. The Hive's front door asks nobody who they are, so neither may depend on it.
 */

interface Readable { text: () => Promise<string>; body?: unknown; headers?: unknown }
/**
 * The words of a request, or null when there are more than `most` bytes of them. It stops reading there:
 * a request that doesn't say how long it is could otherwise fill the memory of the whole website. One that
 * does say it is told so before a byte is read, so that whoever sent it hears the answer.
 */
export async function textUpTo(req: Readable, most: number): Promise<string | null> {
  if (req.headers instanceof Headers && Number(req.headers.get("content-length") ?? 0) > most) return null;
  const stream = req.body as ReadableStream<Uint8Array> | null | undefined;
  if (typeof stream?.getReader !== "function") {
    const text = await req.text();
    return Buffer.byteLength(text) > most ? null : text;
  }
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts).toString("utf8");
    size += value.byteLength;
    if (size > most) {
      void reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
}

/**
 * At most `most` at a time; up to `line` more wait their turn, and whoever comes after that gets null. The
 * Hive shares the website's handful of database connections, so a flood of strangers has to stand in a line
 * of its own instead of in front of everybody's work.
 */
export function onlySoMany(most: number, line: number): <T>(fn: () => Promise<T>) => Promise<T | null> {
  let busy = 0;
  const waiting: Array<() => void> = [];
  return async (fn) => {
    if (busy >= most) {
      if (waiting.length >= line) return null;
      // Whoever leaves hands over their place, so `busy` stays as it is.
      await new Promise<void>((mine) => waiting.push(mine));
    } else busy += 1;
    try { return await fn(); } finally {
      const next = waiting.shift();
      if (next) next(); else busy -= 1;
    }
  };
}
