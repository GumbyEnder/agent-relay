/**
 * What goes out with a shared page or board (plainMedia.ts): the picture, song or video, never where, when or with
 * what it was made. The files are put together here by hand, with a note in every spot where a phone or a program
 * writes one. Run: npx tsx scripts/test-sweep-plain-media.ts
 */
import { PNG } from "pngjs";
import { imageSize } from "../src/lib/buzzy/art";
import { fileAnswer } from "../src/lib/buzzy/filePart";
import { plainMedia, PLAIN_TYPE } from "../src/lib/buzzy/plainMedia";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more === "" ? "" : " — " + String(more).slice(0, 300))); }
};
const latin = (s: string) => Buffer.from(s, "latin1");
const text = (b: Uint8Array | null | undefined) => (b ? Buffer.from(b).toString("latin1") : "");
const HOME = "50.4452N 104.6189W", PLACE = "+50.4452-104.6189+577.000/";
const tells = (b: Uint8Array | null | undefined) => /104\.6189|iPhone|Apple|SECRET/.test(text(b));
const clean = (b: Buffer, type: string) => plainMedia(b, type)?.body;
const same = (a: Uint8Array | undefined, b: Uint8Array) => !!a && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// ── JPEG ──
const seg = (marker: number, body: Buffer) => { const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
/** A TIFF block that says how to turn it and, after that, where it was taken and with what. */
const tiff = (turn: number, order = "MM") => {
  const little = order === "II", b = Buffer.alloc(26);
  b.write(order, 0, "latin1");
  const w16 = (v: number, o: number) => (little ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o)), w32 = (v: number, o: number) => (little ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o));
  w16(42, 2); w32(8, 4); w16(1, 8); w16(0x0112, 10); w16(3, 12); w32(1, 14); w16(turn, 18);
  return Buffer.concat([b, latin("iPhone 15 Pro GPS " + HOME)]);
};
const exif = (turn: number, order = "MM") => seg(0xe1, Buffer.concat([latin("Exif\0\0"), tiff(turn, order)]));
const frame = seg(0xc0, Buffer.from([8, 0, 20, 0, 40, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));   // 40 wide, 20 high as stored
const tables = seg(0xdb, Buffer.alloc(65, 7));
const drawing = Buffer.concat([seg(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])), Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd3, 0x56, 0x78])]);
const END = Buffer.from([0xff, 0xd9]), START = Buffer.from([0xff, 0xd8]);
const jfif = seg(0xe0, Buffer.concat([latin("JFIF\0\u0001\u0002\0\0\u0001\0\u0001"), Buffer.from([1, 1]), latin("SECRET")])), jfxx = seg(0xe0, latin("JFXX\0\u0010SECRET small picture"));
const xmp = seg(0xe1, latin("http://ns.adobe.com/xap/1.0/\0<x>" + HOME + "</x>"));
const icc = seg(0xe2, latin("ICC_PROFILE\0\u0001\u0001colours")), mpf = seg(0xe2, latin("MPF\0where the second picture is"));
const second = Buffer.concat([START, exif(1), frame, tables, drawing, END]);
const photo = Buffer.concat([START, jfif, jfxx, exif(6), xmp, icc, mpf, seg(0xed, latin("Photoshop 3.0\0" + HOME)), seg(0xfe, latin("made at " + HOME)), tables, frame, drawing, END, second]);
check("the made-up photo does say where, five times", text(photo).split(HOME).length - 1 === 5, text(photo).split(HOME).length - 1);
let out = clean(photo, "image/jpeg");
check("JPEG: nothing in it says where or with what, its small pictures included", out && !tells(out) && !/xap|Photoshop|MPF|JFXX/.test(text(out)), text(out));
check("JPEG: the drawing comes through byte for byte", text(out).includes(text(tables)) && text(out).includes(text(frame)) && text(out).endsWith(text(Buffer.concat([drawing, END]))));
check("JPEG: it keeps its colours", text(out).includes("ICC_PROFILE") && text(out).includes("JFIF\0\u0001\u0002\0\0\u0001\0\u0001\0\0"));
check("JPEG: a photo taken upright still stands upright", JSON.stringify(imageSize(Buffer.from(out!))) === '{"w":20,"h":40}');
out = clean(Buffer.concat([START, exif(8, "II"), tables, frame, drawing, END]), "image/jpeg");
check("JPEG: also from a camera that writes the other way round", JSON.stringify(imageSize(Buffer.from(out!))) === '{"w":20,"h":40}' && !tells(out));
const bare = Buffer.concat([START, tables, frame, drawing, END]);
check("JPEG: one without notes stays the same", same(clean(bare, "image/jpeg"), bare));
const scans = Buffer.concat([START, tables, frame, drawing, Buffer.from([0xff]), tables, drawing, END]);   // progressive: more than one drawing, a filling byte between
check("JPEG: one drawn in several goes stays whole", text(clean(scans, "image/jpeg")).split(text(drawing)).length === 3);
out = clean(photo.subarray(0, photo.length - second.length - 5), "image/jpeg");
check("JPEG: one cut off in the middle of its drawing keeps what is there, and gets an end", out && !tells(out) && text(out).endsWith("\u00ff\u00d9") && text(out).includes(text(tables)));
for (const [what, b] of [["cut off before its drawing", photo.subarray(0, photo.length - second.length - drawing.length - 12)], ["empty", Buffer.alloc(0)], ["with a length that lies", Buffer.concat([START, Buffer.from([0xff, 0xe1, 0xff, 0xff, 1, 2])])]] as const) {
  check(`JPEG: ${what} is not passed on`, !clean(b, "image/jpeg"));
}

// ── PNG ──
const pic = new PNG({ width: 3, height: 2 });
pic.data.fill(200);
const plain = PNG.sync.write(pic);
const crc = (() => { const t = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }); return (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }; })();
const chunk = (kind: string, body: Buffer) => { const d = Buffer.concat([latin(kind), body]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(body.length); c.writeUInt32BE(crc(d)); return Buffer.concat([l, d, c]); };
const noted = (turn: number) => Buffer.concat([plain.subarray(0, 33), chunk("tEXt", latin("Location\0" + HOME)), chunk("eXIf", tiff(turn)), chunk("iTXt", latin("XML:com.adobe.xmp\0\0\0\0\0" + HOME)), plain.subarray(33), latin("after the end: " + HOME)]);
out = clean(noted(1), "image/png");
check("PNG: nothing in it says where, and it is the same picture", !tells(out) && same(out, plain), text(out));
out = clean(noted(6), "image/png");
check("PNG: one that has to be turned still says so, and only that", out && !tells(out) && text(out).includes("eXIfMM\0*") && Buffer.compare(PNG.sync.read(Buffer.from(out)).data, pic.data) === 0, text(out));
check("PNG: one that is cut off is not passed on", !clean(plain.subarray(0, plain.length - 6), "image/png"));

// ── GIF ──
const subs = (s: string) => Buffer.concat([Buffer.from([s.length]), latin(s), Buffer.from([0])]);
const image = Buffer.concat([Buffer.from([0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2]), Buffer.from([2, 0x4c, 1, 0])]);
const timing = Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0]), again = Buffer.concat([Buffer.from([0x21, 0xff]), Buffer.from([11]), latin("NETSCAPE2.0"), Buffer.from([3, 1, 0, 0, 0])]);
const gifHead = Buffer.concat([latin("GIF89a"), Buffer.from([2, 0, 1, 0, 0x80, 0, 0]), Buffer.alloc(6, 9)]);
const moving = Buffer.concat([gifHead, again, Buffer.from([0x21, 0xfe]), subs("made at " + HOME), Buffer.from([0x21, 0xff, 11]), latin("XMP DataXMP"), subs(HOME), timing, image, timing, image, Buffer.from([0x3b]), latin(HOME)]);
out = clean(moving, "image/gif");
check("GIF: its comments go, its pictures, their timing and that it repeats stay", same(out, Buffer.concat([gifHead, again, timing, image, timing, image, Buffer.from([0x3b])])), text(out));

// ── WebP and WAV ──
const part = (k: string, d: Buffer, size = d.length) => { const h = Buffer.alloc(8); h.write(k, 0, "latin1"); h.writeUInt32LE(size >>> 0, 4); return Buffer.concat([h, d, Buffer.alloc(d.length % 2)]); };
const riff = (form: string, ...parts: Buffer[]) => { const all = Buffer.concat(parts), h = Buffer.alloc(12); h.write("RIFF"); h.writeUInt32LE(all.length + 4, 4); h.write(form, 8); return Buffer.concat([h, all]); };
const vp8x = Buffer.from([0x0c | 0x10, 0, 0, 0, 9, 0, 0, 4, 0, 0]);
out = clean(riff("WEBP", part("VP8X", vp8x), part("ICCP", latin("colours")), part("VP8L", latin("the drawing")), part("EXIF", tiff(1)), part("XMP ", latin(HOME)), part("NOTE", latin(HOME))), "image/webp");
check("WebP: nothing in it says where, nor that notes follow", out && !tells(out) && text(out).includes("the drawing") && text(out).includes("colours") && out[20] === 0x10 && Buffer.from(out).readUInt32LE(4) === out.length - 8, text(out));
check("WebP: its size can still be read", JSON.stringify(imageSize(Buffer.from(out!))) === '{"w":10,"h":5}');
out = clean(riff("WEBP", part("VP8X", vp8x), part("VP8L", latin("the drawing")), part("EXIF", Buffer.concat([latin("Exif\0\0"), tiff(6)]))), "image/webp");
check("WebP: one that has to be turned still says so, and only that", out && !tells(out) && out[20] === 0x18 && text(out).includes("EXIF") && Buffer.from(out).readUInt32LE(4) === out.length - 8);
const fmt = part("fmt ", Buffer.alloc(16, 1)), sound = Buffer.from("the sound itself.");
out = clean(riff("WAVE", part("LIST", latin("INFO" + HOME)), fmt, part("bext", latin(HOME)), part("data", sound), part("id3 ", latin(HOME))), "audio/wav");
check("WAV: only how to play it, and the sound", same(out, riff("WAVE", fmt, part("data", sound))), text(out));
out = clean(Buffer.concat([riff("WAVE", fmt), part("data", sound, 0xffffffff)]), "audio/wav");
check("WAV: one that was streamed and doesn't know its size keeps its sound", text(out).includes("the sound itself."));

// ── MP4 ──
const atom = (kind: string, ...body: Buffer[]) => { const h = Buffer.alloc(8), b = Buffer.concat(body); h.writeUInt32BE(b.length + 8, 0); h.write(kind, 4, "latin1"); return Buffer.concat([h, b]); };
const day = Buffer.from([0, 0, 0, 0, 0xde, 0xad, 0xbe, 0xef, 0xde, 0xad, 0xbe, 0xef, 9, 9, 9, 9]);
const track = (what: string, ...more: Buffer[]) => atom("trak", atom("tkhd", day), atom("mdia", atom("mdhd", day), atom("hdlr", Buffer.alloc(8), latin(what), Buffer.alloc(12), latin("Apple Video Handler\0")), atom("minf", latin("where the frames are"))), ...more);
const film = latin("frames that happen to hold " + "+11.2233-044.5566/ too");
const cover = atom("meta", atom("ilst", atom("covr", photo)));
const video = (...tracks: Buffer[]) => Buffer.concat([atom("ftyp", latin("isom0000")), atom("mdat", film), atom("moov", atom("mvhd", day), ...tracks, atom("udta", atom("\u00a9xyz", latin("\0\u001a\u0015\u00c7" + PLACE)), atom("\u00a9mod", latin("iPhone 15 Pro")), cover), atom("meta", latin("com.apple.quicktime.make Apple")), atom("SECR", latin("SECRET"))), atom("uuid", latin(HOME))]);
const shot = video(track("vide", atom("udta", latin("SECRET"))), track("soun"));
out = clean(shot, "video/mp4");
check("MP4: no place, no phone, no cover, no program", out && !tells(out), text(out));
check("MP4: nor the day", !text(out).includes("\u00de\u00ad\u00be\u00ef"));
check("MP4: everything a player needs stands where it was", out && out.length === shot.length && text(out).includes(text(film)) && text(out).indexOf("where the frames are") === text(shot).indexOf("where the frames are") && text(out).indexOf("moov") === text(shot).indexOf("moov") && text(out).split("free").length - 1 === 5, text(out).split("free").length - 1);
check("MP4: the stored file is not changed", text(shot).includes(PLACE) && text(shot).includes("iPhone"));
check("MP4: one with a track that writes something down all the way is not passed on", !clean(video(track("vide"), track("meta")), "video/mp4"));
const wide = Buffer.alloc(16); wide.writeUInt32BE(1, 0); wide.write("mdat", 4, "latin1"); wide.writeBigUInt64BE(BigInt(16 + film.length), 8);
check("MP4: boxes with long lengths are read too", !tells(clean(Buffer.concat([atom("ftyp", latin("isom0000")), wide, film, atom("udta", latin(HOME))]), "video/mp4")) && text(clean(Buffer.concat([atom("ftyp", latin("isom0000")), wide, film]), "video/mp4")).includes(text(film)));

// ── MP3, FLAC, and what a browser records ──
const notes = latin("\u00ff\u00fb\u0090\u0000the song itself");
const id3 = Buffer.concat([latin("ID3\u0004\0\0"), Buffer.from([0, 0, 0, photo.length >> 7 ? (photo.length >> 7) & 127 : 0].slice(0, 2)), Buffer.from([(photo.length >> 7) & 127, photo.length & 127]), photo]);
const ape = (() => { const item = latin(HOME), f = Buffer.alloc(32); f.write("APETAGEX", 0, "latin1"); f.writeUInt32LE(2000, 8); f.writeUInt32LE(item.length + 32, 12); f.writeUInt32LE(1, 16); return Buffer.concat([item, f]); })();
const v1 = Buffer.alloc(128); v1.write("TAG" + HOME, 0, "latin1");
check("MP3: the song between its tags, no cover, no title", same(clean(Buffer.concat([id3, notes, ape, v1]), "audio/mpeg"), notes), text(clean(Buffer.concat([id3, notes, ape, v1]), "audio/mpeg")));
const block = (kind: number, last: boolean, d: Buffer) => { const h = Buffer.alloc(4); h.writeUIntBE(d.length, 1, 3); h[0] = kind | (last ? 0x80 : 0); return Buffer.concat([h, d]); };
const info = Buffer.alloc(34, 5), frames = latin("frames");
check("FLAC: how to play it, and the song", same(clean(Buffer.concat([latin("fLaC"), block(0, false, info), block(4, false, latin("LOCATION=" + HOME)), block(6, true, photo), frames]), "audio/flac"), Buffer.concat([latin("fLaC"), block(0, true, info), frames])));
const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), latin("webm, a voice note")]);
check("WebM: a recording goes as it is; one that says where doesn't go at all", same(clean(webm, "video/webm"), webm) && !clean(Buffer.concat([webm, latin("LOCATION " + PLACE)]), "video/webm"));
check("OGG: the same", same(clean(latin("OggS a song"), "audio/ogg"), latin("OggS a song")) && !clean(latin("OggS METADATA_BLOCK_PICTURE=abc"), "audio/ogg"));

// ── AVIF ──
const listed = (...kinds: string[]) => Buffer.concat([atom("ftyp", latin("avif0000")), atom("meta", latin("\0\0\0\0"), atom("iinf", latin("\0\0\0\0\0\u0002"), ...kinds.map((k) => atom("infe", latin("\u0002\0\0\0\0\u0001\0\0" + k + "\0"))))), atom("mdat", latin("the drawing"))]);
check("AVIF: goes as it is; one that comes with notes doesn't go", same(clean(listed("av01"), "image/avif"), listed("av01")) && !clean(listed("av01", "Exif"), "image/avif") && !clean(listed("av01", "mime"), "image/avif"));

// ── the label is only what a browser called it ──
check("a photo that was labelled AVIF is a JPEG, and is cleaned like one", plainMedia(photo, "image/avif")?.type === "image/jpeg" && !tells(clean(photo, "image/avif")));
check("a PNG that was labelled JPEG is a PNG", plainMedia(plain, "image/jpeg")?.type === "image/png");
for (const [what, b, label] of [["a document labelled GIF", latin("%PDF-1.7 SECRET"), "image/gif"], ["a photo labelled video", photo, "video/mp4"], ["a page labelled picture", latin("<script>1</script>"), "image/png"], ["an AVIF labelled MP4", atom("ftyp", latin("avif0000")), "video/mp4"]] as const) {
  check(`${what} is not passed on`, plainMedia(b, label) === null);
}
check("nor is another kind", plainMedia(plain, "image/svg+xml") === null && plainMedia(plain, "image/heic") === null && plainMedia(plain, "text/html") === null && !PLAIN_TYPE.test("model/gltf-binary"));

// ── a file in pieces ──
const ten = Buffer.from("0123456789");
const piece = async (range: string | null, method = "GET") => { const r = fileAnswer(method, range, ten, { "content-type": "audio/mpeg" }); return `${r.status} ${r.headers.get("content-range") ?? r.headers.get("content-length")} ${await r.text()}`; };
const pieces: Array<[string | null, string]> = [[null, "200 10 0123456789"], ["bytes=0-3", "206 bytes 0-3/10 0123"], ["bytes=7-", "206 bytes 7-9/10 789"], ["bytes=-2", "206 bytes 8-9/10 89"], ["bytes=5-99", "206 bytes 5-9/10 56789"], ["bytes=10-", "416 bytes */10 "], ["bytes=5-3", "200 10 0123456789"], ["lines=1-2", "200 10 0123456789"]];
for (const [asked, want] of pieces) check(`asked for ${asked ?? "all of it"}`, (await piece(asked)) === want, await piece(asked));
check("only asked about it: no body", (await piece("bytes=0-3", "HEAD")) === "206 bytes 0-3/10 " && (await piece(null, "HEAD")) === "200 10 ");
console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
