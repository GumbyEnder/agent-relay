/**
 * A picture, a song or a video as other people get it: without where, when and with what it was made.
 *
 * A phone writes the place, the day and its own name into every photo and video, and a song can carry a cover
 * with notes of its own. Somebody who shares a board means to show the picture, not where they live. So the
 * parts of the file that carry such notes are left out here, on the way out; the stored file stays as it is.
 * Nothing is drawn again: picture and sound come through byte for byte, and a photo taken upright still
 * stands upright.
 *
 * What a file is, its first bytes say; its label is only what a browser once called it. What can't be read, or
 * may still say where, is not passed on (null).
 */

/** Labels of what can be shown to anyone. 3D models and documents are not among them. */
export const PLAIN_TYPE = /^(image\/(png|jpeg|gif|webp|avif)|audio\/(mpeg|mp3|mp4|aac|wav|x-wav|wave|ogg|webm|flac|x-m4a)|video\/(mp4|webm))$/;
/** So many parts no real file has: a made-up one is not worth the work. */
const MOST_PARTS = 100_000;

const ascii = (b: Buffer, at: number, n: number) => b.toString("latin1", at, at + n);

// ── how a picture has to be turned: the one note that is kept ────────────

/** 1 to 8, from the TIFF part of an EXIF block between `tiff` and `end` (as in art.ts). */
function turnOf(b: Buffer, tiff: number, end: number): number {
  try {
    const little = ascii(b, tiff, 2) === "II";
    const u16 = (o: number) => (little ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const ifd = tiff + (little ? b.readUInt32LE(tiff + 4) : b.readUInt32BE(tiff + 4));
    for (let e = ifd + 2, k = u16(ifd); k > 0 && e + 12 <= end; k--, e += 12) {
      if (u16(e) === 0x0112) { const turn = u16(e + 8); return turn >= 1 && turn <= 8 ? turn : 1; }
    }
  } catch { /* unreadable: as stored */ }
  return 1;
}
/** An EXIF block's TIFF part that says how to turn the picture, and nothing else. */
const onlyTheTurn = (turn: number) => Buffer.concat([Buffer.from("MM\0*", "latin1"), Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0])]);
const EXIF = Buffer.from("Exif\0\0", "latin1");

// ── pictures ─────────────────────────────────────────────────────────────

function jpeg(b: Buffer): Buffer | null {
  const keep: Buffer[] = [b.subarray(0, 2)];
  let turn = 1, i = 2, ended = false;
  while (!ended && i + 2 <= b.length && keep.length < MOST_PARTS) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; }
    // The end of the picture. What some phones put after it (a second picture, with notes of its own) stays behind.
    if (marker === 0xd9) { ended = true; break; }
    if (i + 4 > b.length) return null;
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    let end = i + 2 + len;
    if (marker === 0xe1 && turn === 1 && ascii(b, i + 4, 6) === "Exif\0\0") turn = turnOf(b, i + 10, end);
    if (marker === 0xda) {   // the drawing itself: everything up to the next mark that isn't part of it
      while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && !(b[end + 1]! >= 0xd0 && b[end + 1]! <= 0xd7) && b[end + 1] !== 0xff)) end++;
      if (end + 1 >= b.length) { end = b.length; ended = true; }   // cut off in the middle: what is there still shows
    }
    // Of the notes only what the colours need is kept: a colour profile and Adobe's own mark. JFIF without its small picture.
    if (marker === 0xe0) {
      if (ascii(b, i + 4, 5) === "JFIF\0" && len >= 16) keep.push(Buffer.concat([Buffer.from([0xff, 0xe0, 0, 16]), b.subarray(i + 4, i + 16), Buffer.from([0, 0])]));
    } else if (!((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) || (marker === 0xee && ascii(b, i + 4, 5) === "Adobe") || (marker === 0xe2 && ascii(b, i + 4, 12) === "ICC_PROFILE\0")) {
      keep.push(b.subarray(i, end));
    }
    i = end;
  }
  if (!ended || keep.length < 2) return null;
  if (turn > 1) { const note = Buffer.concat([EXIF, onlyTheTurn(turn)]), head = Buffer.from([0xff, 0xe1, 0, note.length + 2]); keep.splice(1, 0, head, note); }
  keep.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(keep);
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function pngPart(kind: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(kind, 4, "latin1"); data.copy(out, 8);
  let c = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ out[i]!) & 255]! ^ (c >>> 8);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + data.length);
  return out;
}
function png(b: Buffer): Buffer | null {
  const keep: Buffer[] = [b.subarray(0, 8)];
  let turn = 1;
  for (let i = 8, n = 0; i + 12 <= b.length && n < MOST_PARTS; n++) {
    const end = i + 12 + b.readUInt32BE(i), kind = ascii(b, i + 4, 4);
    if (end > b.length) return null;
    if (kind === "eXIf") turn = turnOf(b, i + 8, end - 4);
    else if (!/^(tEXt|iTXt|zTXt|tIME)$/.test(kind)) keep.push(b.subarray(i, end));
    if (kind === "IEND") {
      if (turn > 1) keep.splice(2, 0, pngPart("eXIf", onlyTheTurn(turn)));   // right after IHDR
      return Buffer.concat(keep);
    }
    i = end;
  }
  return null;
}

function gif(b: Buffer): Buffer | null {
  if (b.length < 14) return null;
  const table = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
  const after = (at: number) => { while (at < b.length && b[at] !== 0) at += b[at]! + 1; return at + 1; };   // past its small blocks
  let i = 13 + table(b[10]!);
  const keep: Buffer[] = [b.subarray(0, i)];
  while (i < b.length && b[i] !== 0x3b) {
    if (keep.length > MOST_PARTS) return null;
    let end = 0, kept = true;
    if (b[i] === 0x2c) end = after(i + 11 + table(b[i + 9] ?? 0));
    else if (b[i] === 0x21) {   // of the extra blocks only the timing of a picture, and that it repeats
      end = after(i + 2);
      kept = b[i + 1] === 0xf9 || (b[i + 1] === 0xff && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(ascii(b, i + 3, 11)));
    } else return null;
    if (end > b.length) return null;
    if (kept) keep.push(b.subarray(i, end));
    i = end;
  }
  return keep.length > 1 ? Buffer.concat([...keep, Buffer.from([0x3b])]) : null;
}

/** RIFF, the wrapping of WebP and WAV: only the named parts, each as it is. `turned` is written as a WebP's EXIF part. */
function riff(b: Buffer, form: string, keeps: RegExp): Buffer | null {
  const keep: Buffer[] = [];
  let turn = 1;
  const stop = form === "WEBP" ? Math.min(b.length, 8 + b.readUInt32LE(4)) : b.length;
  for (let i = 12, n = 0; i + 8 <= stop && n < MOST_PARTS; n++) {
    const kind = ascii(b, i, 4), size = b.readUInt32LE(i + 4);
    let end = i + 8 + size + (size % 2);
    if (kind === "data" && (size === 0 || end > b.length)) end = b.length;   // a sound that was streamed doesn't know its size
    if (end > b.length + 1) return null;
    end = Math.min(end, b.length);
    if (kind === "EXIF") { const tiff = i + 8 + (ascii(b, i + 8, 6) === "Exif\0\0" ? 6 : 0); turn = turnOf(b, tiff, end); }
    if (keeps.test(kind)) keep.push(kind === "VP8X" ? Buffer.from(b.subarray(i, end)) : b.subarray(i, end));
    i = end;
  }
  if (!keep.length) return null;
  if (keep[0] && ascii(keep[0], 0, 4) === "VP8X") {
    keep[0][8] = (keep[0][8]! & ~0x0c) | (turn > 1 ? 0x08 : 0);   // which notes follow: none, or only the turn
    if (turn > 1) { const note = onlyTheTurn(turn), head = Buffer.alloc(8); head.write("EXIF", 0, "latin1"); head.writeUInt32LE(note.length, 4); keep.push(head, note); }
  }
  const all = Buffer.concat(keep), head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1"); head.writeUInt32LE(all.length + 4, 4); head.write(form, 8, "latin1");
  return Buffer.concat([head, all]);
}

// ── songs and videos ─────────────────────────────────────────────────────

/** The boxes a player needs, by where they stand. Whatever else is there is a note. */
const BOXES: Record<string, RegExp> = {
  "": /^(ftyp|styp|moov|mdat|moof|sidx|ssix|mfra|pdin)$/, moov: /^(mvhd|trak|mvex|iods)$/, trak: /^(tkhd|edts|tref|mdia|tapt)$/,
  mdia: /^(mdhd|hdlr|minf|elng)$/, moof: /^(mfhd|traf)$/, traf: /^(tfhd|tfdt|trun|saiz|saio|sbgp|sgpd|senc|subs)$/,
};
/**
 * MP4 and M4A. The notes (place, phone, title, cover) stand in boxes of their own, which a player doesn't need: each
 * becomes an empty box of the same size, so everything else stays where it was. The day of the recording is blanked. A
 * track that is neither picture, sound nor words can hold the place of every second: such a file is not passed on.
 */
function mp4(b: Buffer): Buffer | null {
  const out = Buffer.from(b);
  let boxes = 0;
  const walk = (from: number, to: number, inside: string): boolean => {
    for (let i = from; i + 8 <= to;) {
      if (++boxes > MOST_PARTS) return false;
      const kind = ascii(out, i + 4, 4);
      let size = out.readUInt32BE(i), head = 8;
      if (size === 1) { if (i + 16 > to) return false; size = Number(out.readBigUInt64BE(i + 8)); head = 16; }
      if (size === 0) size = to - i;
      if (size < head) return false;
      const end = Math.min(to, i + size);
      if (!BOXES[inside]!.test(kind)) { out.write("free", i + 4, "latin1"); out.fill(0, i + head, end); }
      else if (BOXES[kind]) { if (!walk(i + head, end, kind)) return false; }
      else if (/^(mvhd|tkhd|mdhd)$/.test(kind)) out.fill(0, i + head + 4, Math.min(end, i + head + 4 + (out[i + head] === 1 ? 16 : 8)));
      else if (kind === "hdlr") {
        if (!/^(vide|soun|text|sbtl|subt|subp|clcp|tmcd|auxv)$/.test(ascii(out, i + head + 8, 4))) return false;
        out.fill(0, Math.min(end, i + head + 24), end);   // the name of the program that made the track
      }
      i = end;
    }
    return true;
  };
  return walk(0, out.length, "") ? out : null;
}

/** MP3 and AAC: the sound between its tags, which hold titles, covers and whatever else somebody put there. */
function mp3(b: Buffer): Buffer | null {
  let from = 0, to = b.length;
  while (from + 10 <= to && ascii(b, from, 3) === "ID3") {
    from += 10 + ((b[from + 6]! & 127) << 21) + ((b[from + 7]! & 127) << 14) + ((b[from + 8]! & 127) << 7) + (b[from + 9]! & 127) + (b[from + 5]! & 0x10 ? 10 : 0);
  }
  if (to - from > 128 && ascii(b, to - 128, 3) === "TAG") to -= 128;
  if (to - from > 32 && ascii(b, to - 32, 8) === "APETAGEX") to -= b.readUInt32LE(to - 20) + (b[to - 9]! & 0x80 ? 32 : 0);
  return to - from > 3 ? b.subarray(from, to) : null;
}

function flac(b: Buffer): Buffer | null {
  const keep: Buffer[] = [];
  let i = 4;
  for (let last = false; !last;) {
    if (i + 4 > b.length || keep.length > MOST_PARTS) return null;
    const kind = b[i]! & 0x7f, end = i + 4 + b.readUIntBE(i + 1, 3);
    if (end > b.length) return null;
    last = (b[i]! & 0x80) !== 0;
    if (kind === 0 || kind === 3) keep.push(Buffer.from(b.subarray(i, end)));   // how to play it, and where to jump to
    i = end;
  }
  if (!keep.length) return null;
  keep.forEach((k, n) => { k[0] = (k[0]! & 0x7f) | (n === keep.length - 1 ? 0x80 : 0); });
  return Buffer.concat([b.subarray(0, 4), ...keep, b.subarray(i)]);
}

/** OGG and WebM are what a browser records. Their notes can't be cut out, so one that has any worth hiding is not passed on. */
function untouched(b: Buffer): Buffer | null {
  const ends = ascii(b, 0, 262_144) + ascii(b, Math.max(262_144, b.length - 262_144), 262_144);
  return /[+-]\d{1,3}\.\d{3,}[+-]\d{1,3}\.\d{3,}|LOCATION|GPS(?:LATITUDE|LONGITUDE|POSITION|COORDINATES)|geo:-?\d|METADATA_BLOCK_PICTURE|image\/(?:jpe?g|png|webp)/i.test(ends) ? null : b;
}

/** AVIF: its list of contents says whether notes (EXIF, XMP) come with the picture. One with notes is not passed on. */
const avif = (b: Buffer): Buffer | null => (/infe[^]{8,10}(Exif|mime)/.test(ascii(b, 0, 65_536)) ? null : b);

// ── which is which ───────────────────────────────────────────────────────

const KINDS: Array<{ is: (b: Buffer) => boolean; clean: (b: Buffer) => Buffer | null; labels: string[] }> = [
  { is: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, clean: jpeg, labels: ["image/jpeg"] },
  { is: (b) => ascii(b, 0, 8) === "\u0089PNG\r\n\u001a\n", clean: png, labels: ["image/png"] },
  { is: (b) => /^GIF8[79]a$/.test(ascii(b, 0, 6)), clean: gif, labels: ["image/gif"] },
  { is: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP", clean: (b) => riff(b, "WEBP", /^(VP8X|VP8 |VP8L|ALPH|ANIM|ANMF|ICCP)$/), labels: ["image/webp"] },
  { is: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WAVE", clean: (b) => riff(b, "WAVE", /^(fmt |data|fact)$/), labels: ["audio/wav", "audio/x-wav", "audio/wave"] },
  { is: (b) => /^ftypavi[fs]$/.test(ascii(b, 4, 8)), clean: avif, labels: ["image/avif"] },
  { is: (b) => ascii(b, 4, 4) === "ftyp" && !/^(hei|hev|mif1|msf1)/.test(ascii(b, 8, 4)), clean: mp4, labels: ["video/mp4", "audio/mp4", "audio/x-m4a", "audio/aac"] },
  { is: (b) => ascii(b, 0, 4) === "OggS", clean: untouched, labels: ["audio/ogg"] },
  { is: (b) => ascii(b, 0, 4) === "fLaC", clean: flac, labels: ["audio/flac"] },
  { is: (b) => b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3, clean: untouched, labels: ["video/webm", "audio/webm"] },
  { is: (b) => ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0), clean: mp3, labels: ["audio/mpeg", "audio/mp3", "audio/aac"] },
];

export interface PlainMedia { body: Uint8Array; type: string }
/**
 * The same picture, song or video without its notes, and what it really is: a PNG that was labelled JPEG is a PNG.
 * Null when it is none of these, isn't what its label promises (a document, a video called a picture), or can't be cleaned.
 */
export function plainMedia(body: Uint8Array, label: string): PlainMedia | null {
  if (!PLAIN_TYPE.test(label)) return null;
  const b = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const kind = KINDS.find((k) => k.is(b));
  const type = kind?.labels.includes(label) ? label : kind?.labels.find((l) => l.split("/")[0] === label.split("/")[0]);
  if (!kind || !type) return null;
  try { const clean = kind.clean(b); return clean ? { body: clean, type } : null; } catch { return null; }
}
