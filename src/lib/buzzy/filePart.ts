/**
 * A file as an answer, whole or the piece that was asked for. Safari and iPhones ask for a song or a video
 * in pieces, and play nothing from a server that only sends it whole.
 */
export function fileAnswer(method: string, asked: string | null | undefined, body: Uint8Array, more: Record<string, string>): Response {
  const size = body.byteLength;
  const headers: Record<string, string> = { ...more, "accept-ranges": "bytes" };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(asked ?? ""));
  // "5 to 3" is no piece at all, and is answered as if nothing had been asked (RFC 9110, 14.1.1).
  if (range && (range[1] || range[2]) && !(range[1] && range[2] && Number(range[2]) < Number(range[1]))) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    const part = body.subarray(start, end + 1);
    return new Response(method === "HEAD" ? null : (part as unknown as BodyInit), {
      status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(part.byteLength) },
    });
  }
  return new Response(method === "HEAD" ? null : (body as unknown as BodyInit), { status: 200, headers: { ...headers, "content-length": String(size) } });
}
