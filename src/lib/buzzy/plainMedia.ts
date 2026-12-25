/**
 * A picture, a song or a video as other people get it: without where it was taken.
 *
 * A phone writes the place, the day and its own name into every photo (EXIF, XMP), and the place into every
 * video. Somebody who shares a board means to show the picture, not where they live. So the parts of the file
 * that carry such notes are left out here, on the way out; the stored file stays as it is. Nothing is drawn
 * again: the picture itself comes through byte for byte, and a photo taken upright still stands upright.
 *
 * What can't be read is not passed on (null): a file that might still hold a place is no picture to share.
 */

/** What can be shown to anyone: kinds whose notes this knows how to take out. AVIF is not one of them. */
export const PLAIN_TYPE = /^(image\/(png|jpeg|gif|webp)|audio\/(mpeg|mp3|mp4|aac|wav|x-wav|wave|ogg|webm|flac|x-m4a)|video\/(mp4|webm))$/;

const ascii = (b: Buffer, at: number, n: number) => b.toString("latin1", at, at + n);

/** 1 to 8: how a JPEG says it has to be turned, from its EXIF block at `at` (as in art.ts). */
function turnOf(b: Buffer, at: number, len: number): number {
  try {
    if (ascii(b, at + 4, 6) !== "Exif\0\0") return 1;
    const tiff = at + 10, end = Math.min(b.length, at + 2 + len), little = ascii(b, tiff, 2) === "II";
    const u16 = (o: number) => (little ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const ifd = tiff + (little ? b.readUInt32LE(tiff + 4) : b.readUInt32BE(tiff + 4));
    for (let e = ifd + 2, k = u16(ifd); k > 0 && e + 12 <= end; k--, e += 12) if (u16(e) === 0x0112) return u16(e + 8);
  } catch { /* unreadable: as stored */ }
  return 1;
}
/** An EXIF block that says how to turn the picture, and nothing else. */
const onlyTheTurn = (turn: number) => Buffer.concat([
  Buffer.from([0xff, 0xe1, 0x00, 0x22]), Buffer.from("Exif\0\0MM\0*", "latin1"), Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]),
]);

function jpeg(b: Buffer): Buffer | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const keep: Buffer[] = [b.subarray(0, 2)];
  let turn = 1, i = 2;
  while (i + 2 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd9) {
      // The end of the picture. What some phones put after it (a second picture, with notes of its own) stays behind.
      keep.push(b.subarray(i, i + 2));
      break;
    }
    if (i + 4 > b.length) return null;
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    let end = i + 2 + len;
    if (marker === 0xe1 && turn === 1) turn = turnOf(b, i, len);
    if (marker === 0xda) {   // the drawing itself: everything up to the next mark that isn't part of it
      while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && !(b[end + 1]! >= 0xd0 && b[end + 1]! <= 0xd7) && b[end + 1] !== 0xff)) end++;
      if (end + 1 >= b.length) {   // cut off in the middle of the drawing: what is there still shows, and gets its end back
        keep.push(b.subarray(i, b.length), Buffer.from([0xff, 0xd9]));
        break;
      }
    }
    // Of the notes only what the colours need is kept: JFIF, a colour profile, Adobe's own mark.
    const note = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    if (!note || marker === 0xe0 || marker === 0xee || (marker === 0xe2 && ascii(b, i + 4, 11) === "ICC_PROFILE")) keep.push(b.subarray(i, end));
    i = end;
  }
  const last = keep[keep.length - 1]!;
  if (keep.length < 2 || last.length !== 2 || last[1] !== 0xd9) return null;   // it never came to an end
  if (turn > 1 && turn <= 8) keep.splice(1, 0, onlyTheTurn(turn));
  return Buffer.concat(keep);
}

function png(b: Buffer): Buffer | null {
  if (b.length < 20 || b.readUInt32BE(0) !== 0x89504e47) return null;
  const keep: Buffer[] = [b.subarray(0, 8)];
  for (let i = 8; i + 12 <= b.length;) {
    const end = i + 12 + b.readUInt32BE(i), kind = ascii(b, i + 4, 4);
    if (end > b.length) return null;
    if (!/^(eXIf|tEXt|iTXt|zTXt|tIME)$/.test(kind)) keep.push(b.subarray(i, end));
    if (kind === "IEND") return Buffer.concat(keep);
    i = end;
  }
  return null;
}

function webp(b: Buffer): Buffer | null {
  if (b.length < 20 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const keep: Buffer[] = [];
  const stop = Math.min(b.length, 8 + b.readUInt32LE(4));
  for (let i = 12; i + 8 <= stop;) {
    const kind = ascii(b, i, 4), end = i + 8 + b.readUInt32LE(i + 4) + (b.readUInt32LE(i + 4) % 2);
    if (end > b.length) return null;
    if (kind !== "EXIF" && kind !== "XMP ") {
      const part = Buffer.from(b.subarray(i, end));
      if (kind === "VP8X") part[8] = part[8]! & ~0x0c;   // it no longer says that notes follow
      keep.push(part);
    }
    i = end;
  }
  if (!keep.length) return null;
  const all = Buffer.concat(keep), head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1"); head.writeUInt32LE(all.length + 4, 4); head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, all]);
}

/** MP4 and M4A: a phone writes the place as "+50.4452-104.6189+577.0/" in the film's own index. It becomes nowhere, in the same room. */
function mp4(b: Buffer): Buffer | null {
  let out: Buffer | null = null;
  for (let i = 0; i + 8 <= b.length;) {
    let size = b.readUInt32BE(i), head = 8;
    if (size === 1 && i + 16 <= b.length) { size = Number(b.readBigUInt64BE(i + 8)); head = 16; }
    if (size === 0) size = b.length - i;
    if (size < head) return null;
    const end = Math.min(b.length, i + size);
    if (/^(moov|meta|udta|uuid)$/.test(ascii(b, i + 4, 4))) {
      for (const m of ascii(b, i, end - i).matchAll(/[+-]\d{1,3}\.\d{2,}[+-]\d{1,3}\.\d{2,}(?:[+-]\d+(?:\.\d+)?)?\/?/g)) {
        out ??= Buffer.from(b);
        out.write(m[0].replace(/\d/g, "0"), i + m.index, "latin1");
      }
    }
    i += size;
  }
  return out ?? b;
}

/** The same file without its notes about where and with what it was made. Null when that can't be told. */
export function plainMedia(body: Uint8Array, type: string): Uint8Array | null {
  const b = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  try {
    if (!PLAIN_TYPE.test(type)) return null;
    if (type === "image/jpeg") return jpeg(b);
    if (type === "image/png") return png(b);
    if (type === "image/webp") return webp(b);
    if (/^(video|audio)\/mp4$|x-m4a$/.test(type)) return mp4(b);
    return body;   // GIF, MP3, WAV, OGG, FLAC, WebM: nothing in them says where
  } catch { return null; }
}
