/* A content-independent ceiling for a repainted texture. Keep the browser's usual
 * PNG/JPEG when it fits; otherwise encode the same RGBA pixels as a stored PNG.
 * PNG: https://www.w3.org/TR/png/ (RGBA8, filter 0, zlib stored blocks).
 * This fallback makes the preflight a bound even if a browser encoder adds more
 * overhead than expected. It never resizes the picture or discards its alpha.
 */
const rawSize = (w, h) => (w * 4 + 1) * h;
const storedSize = (w, h) => { const n = rawSize(w, h); return 63 + n + 5 * Math.ceil(n / 65535); };
export const textureByteLimit = (w, h) => storedSize(w, h) + 65536;

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  return c >>> 0;
});

/** A PNG with an exact, content-independent size, used only when the native encoder exceeds its reservation. */
export function storedRgbaPng(rgba, w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 || rgba.length !== w * h * 4) throw new Error("invalid texture pixels");
  const raw = new Uint8Array(rawSize(w, h));
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const z = new Uint8Array(raw.length + 5 * Math.ceil(raw.length / 65535) + 6);
  z.set([0x78, 0x01]);
  let at = 2, a = 1, b = 0;
  for (let i = 0; i < raw.length; i += 65535) {
    const n = Math.min(65535, raw.length - i);
    z[at++] = i + n === raw.length ? 1 : 0;
    z[at++] = n & 255; z[at++] = n >>> 8;
    z[at++] = (~n) & 255; z[at++] = ((~n) >>> 8) & 255;
    z.set(raw.subarray(i, i + n), at); at += n;
    for (let j = i; j < i + n; j++) { a = (a + raw[j]) % 65521; b = (b + a) % 65521; }
  }
  new DataView(z.buffer).setUint32(at, ((b << 16) | a) >>> 0);
  const out = new Uint8Array(storedSize(w, h));
  const dv = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let end = 8;
  const chunk = (type, data) => {
    dv.setUint32(end, data.length); end += 4;
    const start = end;
    for (let i = 0; i < 4; i++) out[end++] = type.charCodeAt(i);
    out.set(data, end); end += data.length;
    let crc = 0xffffffff;
    for (let i = start; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ out[i]) & 255];
    dv.setUint32(end, (crc ^ 0xffffffff) >>> 0); end += 4;
  };
  const ihdr = new Uint8Array(13), header = new DataView(ihdr.buffer);
  header.setUint32(0, w); header.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;
  chunk("IHDR", ihdr); chunk("IDAT", z); chunk("IEND", new Uint8Array(0));
  return out;
}
